package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Loops selects which daemon loops are enabled.
type Loops struct {
	Keeper   bool
	Deliver  bool
	Webhooks bool
}

// Daemon runs the axon keeper, delivery relayer and webhook relay
// loops against the core realm. All chain access goes through the
// ChainReader/ChainWriter interfaces, and webhook delivery through
// Poster, so the whole daemon is testable with fakes. In DryRun mode
// it computes and logs the actions it would take without sending any
// transaction or HTTP request.
type Daemon struct {
	Reader ChainReader
	Writer ChainWriter
	Poster *Poster
	Cfg    *Config
	Loops  Loops
	DryRun bool
	Logf   func(format string, args ...any)

	failSkip map[uint64]int // jobID -> polls to skip after a failure report
}

func (d *Daemon) logf(format string, args ...any) {
	if d.Logf != nil {
		d.Logf(format, args...)
		return
	}
	fmt.Printf(format+"\n", args...)
}

// RunOnce performs one iteration of every enabled loop.
func (d *Daemon) RunOnce(ctx context.Context) {
	if d.failSkip == nil {
		d.failSkip = map[uint64]int{}
	}
	if d.Loops.Keeper {
		d.keeperOnce(ctx)
	}
	if d.Loops.Deliver {
		d.deliverOnce(ctx)
	}
	if d.Loops.Webhooks {
		d.webhooksOnce(ctx)
	}
}

// Run polls until the context is cancelled.
func (d *Daemon) Run(ctx context.Context, interval time.Duration) {
	d.logf("axon daemon started (interval %s, dry-run %v)", interval, d.DryRun)
	t := time.NewTicker(interval)
	defer t.Stop()
	d.RunOnce(ctx)
	for {
		select {
		case <-ctx.Done():
			d.logf("axon daemon stopped")
			return
		case <-t.C:
			d.RunOnce(ctx)
		}
	}
}

func (d *Daemon) keeperOnce(ctx context.Context) {
	// Poll the DoS-proof getter (core state only), then confirm each
	// job with its own CheckJob qeval: a target whose CheckUpkeep
	// panics fails only its own confirmation, never the whole loop.
	due, err := d.Reader.DueJobs()
	if err != nil {
		d.logf("keeper: DueJobsJSON: %v", err)
		return
	}
	for _, job := range due {
		if d.failSkip[job.ID] > 0 {
			d.failSkip[job.ID]--
			continue
		}
		// Client-side gas-drain guard (defense in depth behind the
		// contract's CheckJob balance gate): never send an ExecuteJob
		// transaction for a job that cannot pay its reward.
		if job.Balance < job.RewardUgnot {
			d.logf("keeper: skip job %d %q: balance %d < reward %d", job.ID, job.Name, job.Balance, job.RewardUgnot)
			continue
		}
		ready, err := d.Reader.CheckJob(job.ID)
		if err != nil {
			d.logf("keeper: CheckJob(%d) %q failed (broken target?): %v — skipped", job.ID, job.Name, err)
			continue
		}
		if !ready {
			continue
		}
		if d.DryRun {
			d.logf("keeper: [dry-run] would ExecuteJob(%d) %q", job.ID, job.Name)
			continue
		}
		res, err := d.Writer.ExecuteJob(job.ID)
		if err != nil {
			d.logf("keeper: ExecuteJob(%d) %q tx failed: %v", job.ID, job.Name, err)
			if !IsAbortError(err) {
				// Local/transport failure (RPC down, no password,
				// timeout): the transaction never ran on-chain, so
				// there is no failure to report — just retry later.
				continue
			}
			rep, rerr := d.Writer.ReportJobFailure(job.ID)
			if rerr != nil {
				d.logf("keeper: ReportJobFailure(%d): %v", job.ID, rerr)
			} else {
				d.logf("keeper: ReportJobFailure(%d) -> %s", job.ID, rep)
			}
			d.failSkip[job.ID] = 2 // back off this job for two polls
			continue
		}
		d.logf("keeper: ExecuteJob(%d) %q -> %s", job.ID, job.Name, res)
		if !strings.HasPrefix(res, "executed:") {
			// Soft state (insufficient-balance, not-due, paused,
			// cooldown, executing): back off instead of re-sending a
			// transaction every poll.
			d.failSkip[job.ID] = 2
		}
	}
}

func (d *Daemon) deliverOnce(ctx context.Context) {
	pending, err := d.Reader.PendingDeliveries()
	if err != nil {
		d.logf("deliver: PendingDeliveriesJSON: %v", err)
		return
	}
	for _, p := range pending {
		if !p.Funded {
			// v1: an incentivized subscription whose escrow cannot
			// cover the delivery reward would only answer
			// "insufficient-balance" on-chain — skip it here and
			// never burn the relayer's gas on unpayable work.
			d.logf("deliver: skip unfunded delivery (event %d, sub %d): reward %d > sub balance %d", p.EventID, p.SubID, p.RewardUgnot, p.SubBalance)
			continue
		}
		if d.DryRun {
			d.logf("deliver: [dry-run] would DeliverTo(event %d, sub %d) on %s", p.EventID, p.SubID, p.Topic)
			continue
		}
		res, err := d.Writer.DeliverTo(p.EventID, p.SubID)
		if err != nil {
			d.logf("deliver: DeliverTo(event %d, sub %d) tx failed: %v", p.EventID, p.SubID, err)
			if !IsAbortError(err) {
				// Local/transport failure: the delivery never ran
				// on-chain. Marking it failed would punish a healthy
				// subscriber for our network hiccup — just retry.
				continue
			}
			rep, rerr := d.Writer.MarkDeliveryFailed(p.EventID, p.SubID)
			if rerr != nil {
				d.logf("deliver: MarkDeliveryFailed(event %d, sub %d): %v", p.EventID, p.SubID, rerr)
			} else {
				d.logf("deliver: MarkDeliveryFailed(event %d, sub %d) -> %s", p.EventID, p.SubID, rep)
			}
			continue
		}
		if res == "insufficient-balance" || res == "quarantined" {
			// Soft state (raced with a drain, or the sub was
			// quarantined after the poll): nothing to finalize,
			// just move on — the next poll sees fresh state.
			d.logf("deliver: DeliverTo(event %d, sub %d) soft-skipped: %s", p.EventID, p.SubID, res)
			continue
		}
		d.logf("deliver: DeliverTo(event %d, sub %d) -> %s", p.EventID, p.SubID, res)
	}
}

func (d *Daemon) webhooksOnce(ctx context.Context) {
	if len(d.Cfg.Webhooks) == 0 {
		return
	}
	events, err := d.Reader.EventsSince(d.Cfg.LastSeenID)
	if err != nil {
		d.logf("webhooks: EventsSinceJSON(%d): %v", d.Cfg.LastSeenID, err)
		return
	}
	for _, ev := range events {
		body, err := json.Marshal(ev)
		if err != nil {
			continue
		}
		for _, w := range d.Cfg.Webhooks {
			if w.Topic != ev.Topic {
				continue
			}
			if d.DryRun {
				d.logf("webhooks: [dry-run] would POST event %d (%s) to %s", ev.ID, ev.Topic, w.URL)
				continue
			}
			attempts, err := d.Poster.Post(w, body)
			if err != nil {
				d.logf("webhooks: POST event %d to %s failed after %d attempts: %v", ev.ID, w.URL, attempts, err)
			} else {
				d.logf("webhooks: POST event %d (%s) to %s ok (%d attempt(s))", ev.ID, ev.Topic, w.URL, attempts)
			}
		}
		if !d.DryRun && ev.ID > d.Cfg.LastSeenID {
			d.Cfg.LastSeenID = ev.ID
		}
	}
	if !d.DryRun && len(events) > 0 {
		if err := d.Cfg.Save(); err != nil {
			d.logf("webhooks: saving cursor: %v", err)
		}
	}
}
