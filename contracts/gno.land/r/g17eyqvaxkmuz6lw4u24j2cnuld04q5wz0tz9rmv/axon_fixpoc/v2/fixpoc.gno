// Package axon_fixpoc is a TEST-SUPPORT attacker target for the A1
// regression test (Test19 in axon/v2). It is not part of the axon
// deployment: do not deploy this realm to mainnet. It exists
// because the reentrant ReportJobFailure variant can only be
// reproduced by a real target realm, not from a test file.
//
// Drain is always ready. On its first PerformUpkeep it tries the A1
// reentrant variant: report its own job as failed (which used to
// clear the executing guard) and then execute its own job in a loop
// from inside the upkeep.
package axon_fixpoc

import (
	core "gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2"
)

type Drain struct {
	SelfID       uint64
	Calls        int
	ReportResult string
	Inner        []string
}

func (d *Drain) CheckUpkeep() (bool, string) { return true, "drain" }

func (d *Drain) PerformUpkeep(cur realm, payload string) {
	d.Calls++
	if d.Calls > 1 {
		return // nested executions just succeed
	}
	d.ReportResult = core.ReportJobFailure(cross(cur), d.SelfID)
	for i := 0; i < 9; i++ {
		d.Inner = append(d.Inner, core.ExecuteJob(cross(cur), d.SelfID))
	}
}

var drain = &Drain{}

// Register registers Drain as interval-0 job "fixpoc-drain".
func Register(cur realm, owner address, rewardUgnot int64) uint64 {
	id := core.RegisterJob(cross(cur), "fixpoc-drain", owner, drain, 0, rewardUgnot, 3)
	drain.SelfID = id
	return id
}

func ReportResult() string { return drain.ReportResult }
func Inner() []string      { return drain.Inner }
func Calls() int           { return drain.Calls }
