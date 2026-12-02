package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// --- HMAC signing ---

func TestSignKnownVector(t *testing.T) {
	// Classic HMAC-SHA256 test vector (key "key", message "The quick...").
	got := Sign("key", []byte("The quick brown fox jumps over the lazy dog"))
	want := "sha256=f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
	if got != want {
		t.Fatalf("Sign = %s, want %s", got, want)
	}
	if !VerifySign("key", []byte("The quick brown fox jumps over the lazy dog"), want) {
		t.Fatalf("VerifySign rejected a valid signature")
	}
	if VerifySign("key", []byte("tampered"), want) {
		t.Fatalf("VerifySign accepted a tampered body")
	}
}

// --- webhook poster retry/backoff ---

func testPoster() *Poster {
	p := NewPoster()
	p.Sleep = func(time.Duration) {} // no real waiting in tests
	return p
}

func TestPosterRetriesOn500ThenSucceeds(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&calls, 1)
		if n < 3 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	wh := Webhook{ID: 1, Topic: "vault.tick", URL: srv.URL, Secret: "s"}
	attempts, err := testPoster().Post(wh, []byte("{}"))
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if attempts != 3 {
		t.Fatalf("attempts = %d, want 3", attempts)
	}
}

func TestPosterExhaustsRetries(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer srv.Close()
	p := testPoster()
	wh := Webhook{ID: 1, Topic: "t", URL: srv.URL, Secret: "s"}
	attempts, err := p.Post(wh, []byte("{}"))
	if err == nil {
		t.Fatalf("expected error")
	}
	if attempts != 1+p.MaxRetries {
		t.Fatalf("attempts = %d, want %d", attempts, 1+p.MaxRetries)
	}
}

func TestPosterDoesNotRetry4xx(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer srv.Close()
	wh := Webhook{ID: 1, Topic: "t", URL: srv.URL, Secret: "s"}
	if _, err := testPoster().Post(wh, []byte("{}")); err == nil {
		t.Fatalf("expected error")
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1 (no retry on 4xx)", calls)
	}
}

func TestPosterSendsValidSignature(t *testing.T) {
	var gotSig string
	var gotBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotSig = r.Header.Get("X-Axon-Signature")
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	wh := Webhook{ID: 1, Topic: "t", URL: srv.URL, Secret: "topsecret"}
	body := []byte(`{"id":7,"topic":"t"}`)
	if _, err := testPoster().Post(wh, body); err != nil {
		t.Fatalf("Post: %v", err)
	}
	if !VerifySign("topsecret", gotBody, gotSig) {
		t.Fatalf("server saw invalid signature %q", gotSig)
	}
}

// --- qeval parsing ---

func TestParseQEvalString(t *testing.T) {
	cases := []struct{ in, want string }{
		{`("hello" string)`, "hello"},
		{`("[]" string)`, "[]"},
		{`("[{\"id\":1}]" string)`, `[{"id":1}]`},
		{"(\"a\\nb\" string)", "a\nb"},
	}
	for _, c := range cases {
		got, err := ParseQEvalString(c.in)
		if err != nil {
			t.Fatalf("ParseQEvalString(%q): %v", c.in, err)
		}
		if got != c.want {
			t.Fatalf("ParseQEvalString(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	if _, err := ParseQEvalString(`(42 int)`); err == nil {
		t.Fatalf("expected error for non-string result")
	}
}

// fakeABCI serves one canned vm/qeval printed result in the tm2
// JSON-RPC envelope (payload in ResponseBase.Data, base64).
func fakeABCI(t *testing.T, printed string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp := map[string]any{
			"result": map[string]any{
				"response": map[string]any{
					"ResponseBase": map[string]any{
						"Data": base64.StdEncoding.EncodeToString([]byte(printed)),
					},
				},
			},
		}
		_ = json.NewEncoder(w).Encode(resp)
	}))
}

func TestJobsGetterParses(t *testing.T) {
	jobsJSON := `[{"id":1,"name":"vault","owner":"g1a","target":"gno.land/r/x/axon_vault/v0","intervalBlocks":0,"rewardUgnot":200000,"balance":300000,"paused":false,"failures":0,"maxFailures":3,"executions":1,"lastRunHeight":11,"nextRunHeight":11}]`
	printed := fmt.Sprintf("(%s string)", strconvQuote(jobsJSON))
	srv := fakeABCI(t, printed)
	defer srv.Close()
	cfg := &Config{RPC: srv.URL, CorePath: "gno.land/r/ns/axon/v0"}
	jobs, err := NewChainClient(cfg).Jobs()
	if err != nil {
		t.Fatalf("Jobs: %v", err)
	}
	if len(jobs) != 1 || jobs[0].Name != "vault" || jobs[0].Balance != 300000 {
		t.Fatalf("jobs = %+v", jobs)
	}
}

func TestCheckJobParsesBoolStrictly(t *testing.T) {
	// Regression: CheckJob returns (ready bool, payload string) and the
	// payload is arbitrary target text. A ready=false result whose
	// payload contains "(true" must NOT parse as ready.
	srv := fakeABCI(t, `(false bool) ("(true story" string)`)
	defer srv.Close()
	cfg := &Config{RPC: srv.URL, CorePath: "gno.land/r/ns/axon/v0"}
	ready, err := NewChainClient(cfg).CheckJob(1)
	if err != nil {
		t.Fatalf("CheckJob: %v", err)
	}
	if ready {
		t.Fatal("ready=false with '(true' in payload parsed as ready")
	}

	srv2 := fakeABCI(t, `(true bool) ("tick-1" string)`)
	defer srv2.Close()
	cfg2 := &Config{RPC: srv2.URL, CorePath: "gno.land/r/ns/axon/v0"}
	ready2, err := NewChainClient(cfg2).CheckJob(1)
	if err != nil {
		t.Fatalf("CheckJob: %v", err)
	}
	if !ready2 {
		t.Fatal("ready=true parsed as not ready")
	}
}

// strconvQuote produces a Go double-quoted literal (JSON-compatible
// for the payloads used here).
func strconvQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// --- daemon with fakes ---

type fakeChain struct {
	ready      []Job
	pending    []PendingDelivery
	events     []Event
	execErr    map[uint64]bool
	execResult map[uint64]string
	delivErr   map[[2]uint64]bool
	// transport errors: no abort markers, so IsAbortError is false.
	execTransport  map[uint64]bool
	delivTransport map[[2]uint64]bool
	checkErr       map[uint64]bool

	execCalls   []uint64
	reportCalls []uint64
	delivCalls  [][2]uint64
	markCalls   [][2]uint64
	eventsCalls []uint64
}

func (f *fakeChain) ReadyJobs() ([]Job, error) { return f.ready, nil }
func (f *fakeChain) DueJobs() ([]Job, error)   { return f.ready, nil }
func (f *fakeChain) Jobs() ([]Job, error)      { return f.ready, nil }
func (f *fakeChain) CheckJob(id uint64) (bool, error) {
	if f.checkErr[id] {
		return false, fmt.Errorf("qeval rpc error: panic: target CheckUpkeep aborted")
	}
	return true, nil
}
func (f *fakeChain) PendingDeliveries() ([]PendingDelivery, error) {
	return f.pending, nil
}
func (f *fakeChain) EventsSince(afterID uint64) ([]Event, error) {
	f.eventsCalls = append(f.eventsCalls, afterID)
	var out []Event
	for _, e := range f.events {
		if e.ID > afterID {
			out = append(out, e)
		}
	}
	return out, nil
}
func (f *fakeChain) ExecuteJob(id uint64) (string, error) {
	f.execCalls = append(f.execCalls, id)
	if f.execErr[id] {
		return "", fmt.Errorf("gnokey ExecuteJob failed: --= Error =-- panic: target aborted")
	}
	if f.execTransport[id] {
		return "", fmt.Errorf("gnokey ExecuteJob failed: dial tcp 127.0.0.1:26657: connection refused")
	}
	if r, ok := f.execResult[id]; ok {
		return r, nil
	}
	return "executed:x", nil
}
func (f *fakeChain) ReportJobFailure(id uint64) (string, error) {
	f.reportCalls = append(f.reportCalls, id)
	return "reported", nil
}
func (f *fakeChain) DeliverTo(eventID, subID uint64) (string, error) {
	f.delivCalls = append(f.delivCalls, [2]uint64{eventID, subID})
	if f.delivErr[[2]uint64{eventID, subID}] {
		return "", fmt.Errorf("gnokey DeliverTo failed: --= Error =-- panic: handler aborted")
	}
	if f.delivTransport[[2]uint64{eventID, subID}] {
		return "", fmt.Errorf("gnokey DeliverTo failed: dial tcp 127.0.0.1:26657: connection refused")
	}
	return "delivered", nil
}
func (f *fakeChain) MarkDeliveryFailed(eventID, subID uint64) (string, error) {
	f.markCalls = append(f.markCalls, [2]uint64{eventID, subID})
	return "marked-failed", nil
}

func quietDaemon(fc *fakeChain, cfg *Config, dry bool) *Daemon {
	return &Daemon{
		Reader: fc, Writer: fc, Poster: testPoster(), Cfg: cfg,
		Loops:  Loops{Keeper: true, Deliver: true, Webhooks: true},
		DryRun: dry,
		Logf:   func(string, ...any) {},
	}
}

func TestDaemonDryRunSendsNothing(t *testing.T) {
	fc := &fakeChain{
		ready:   []Job{{ID: 1, Name: "vault"}},
		pending: []PendingDelivery{{EventID: 5, SubID: 2, Topic: "vault.tick", Funded: true}},
		events:  []Event{{ID: 5, Topic: "vault.tick", Payload: "tick-1"}},
	}
	cfg := &Config{Webhooks: []Webhook{{ID: 1, Topic: "vault.tick", URL: "http://127.0.0.1:1/never", Secret: "s"}}}
	d := quietDaemon(fc, cfg, true)
	d.RunOnce(context.Background())
	if len(fc.execCalls) != 0 || len(fc.delivCalls) != 0 || len(fc.reportCalls) != 0 || len(fc.markCalls) != 0 {
		t.Fatalf("dry-run sent transactions: exec=%v deliv=%v report=%v mark=%v",
			fc.execCalls, fc.delivCalls, fc.reportCalls, fc.markCalls)
	}
	if cfg.LastSeenID != 0 {
		t.Fatalf("dry-run advanced the cursor to %d", cfg.LastSeenID)
	}
}

func TestDaemonFailurePaths(t *testing.T) {
	fc := &fakeChain{
		ready:    []Job{{ID: 9, Name: "broken"}},
		pending:  []PendingDelivery{{EventID: 3, SubID: 4, Topic: "vault.tick", Funded: true}},
		execErr:  map[uint64]bool{9: true},
		delivErr: map[[2]uint64]bool{{3, 4}: true},
	}
	cfg := &Config{}
	d := quietDaemon(fc, cfg, false)
	d.RunOnce(context.Background())
	if len(fc.reportCalls) != 1 || fc.reportCalls[0] != 9 {
		t.Fatalf("reportCalls = %v, want [9]", fc.reportCalls)
	}
	if len(fc.markCalls) != 1 || fc.markCalls[0] != [2]uint64{3, 4} {
		t.Fatalf("markCalls = %v, want [[3 4]]", fc.markCalls)
	}
}

func TestDaemonSkipsUnderfundedAndBacksOffSoftState(t *testing.T) {
	fc := &fakeChain{
		ready: []Job{
			{ID: 2, Name: "poor", Balance: 100, RewardUgnot: 200},
			{ID: 3, Name: "soft", Balance: 1000, RewardUgnot: 100},
		},
		execResult: map[uint64]string{3: "insufficient-balance"},
	}
	d := quietDaemon(fc, &Config{}, false)
	d.RunOnce(context.Background())
	if len(fc.execCalls) != 1 || fc.execCalls[0] != 3 {
		t.Fatalf("execCalls = %v, want [3] (underfunded job skipped)", fc.execCalls)
	}
	d.RunOnce(context.Background())
	if len(fc.execCalls) != 1 {
		t.Fatalf("soft-state job re-executed during backoff: %v", fc.execCalls)
	}
}

func TestDaemonTransportErrorsAreNotReported(t *testing.T) {
	// A local/transport failure (RPC down, timeout, no password)
	// must NOT file ReportJobFailure / MarkDeliveryFailed: the
	// transaction never ran on-chain, so there is no failure to
	// attest — filing one would punish healthy jobs/subscribers.
	fc := &fakeChain{
		ready:          []Job{{ID: 5, Name: "net", Balance: 1000, RewardUgnot: 100}},
		pending:        []PendingDelivery{{EventID: 9, SubID: 4, Topic: "t", Funded: true}},
		execTransport:  map[uint64]bool{5: true},
		delivTransport: map[[2]uint64]bool{{9, 4}: true},
	}
	d := quietDaemon(fc, &Config{}, false)
	d.RunOnce(context.Background())
	if len(fc.reportCalls) != 0 {
		t.Fatalf("reportCalls = %v, want none for a transport error", fc.reportCalls)
	}
	if len(fc.markCalls) != 0 {
		t.Fatalf("markCalls = %v, want none for a transport error", fc.markCalls)
	}
}

func TestDaemonSkipsJobWhoseCheckFails(t *testing.T) {
	// DueJobsJSON is core-state only, so a target whose CheckUpkeep
	// panics appears in the due list; its per-job CheckJob qeval
	// fails and the daemon must skip just that job, not the loop.
	fc := &fakeChain{
		ready: []Job{
			{ID: 1, Name: "broken", Balance: 1000, RewardUgnot: 100},
			{ID: 2, Name: "fine", Balance: 1000, RewardUgnot: 100},
		},
		checkErr: map[uint64]bool{1: true},
	}
	d := quietDaemon(fc, &Config{}, false)
	d.RunOnce(context.Background())
	if len(fc.execCalls) != 1 || fc.execCalls[0] != 2 {
		t.Fatalf("execCalls = %v, want [2] (broken-check job skipped)", fc.execCalls)
	}
}

func TestDaemonWebhookRelayAndCursor(t *testing.T) {
	var bodies [][]byte
	var sigs []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, b)
		sigs = append(sigs, r.Header.Get("X-Axon-Signature"))
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	fc := &fakeChain{
		events: []Event{
			{ID: 7, Topic: "vault.tick", Payload: "tick-1"},
			{ID: 8, Topic: "other.topic", Payload: "ignored"},
			{ID: 9, Topic: "vault.tick", Payload: "tick-2"},
		},
	}
	// Point HOME at a temp dir so cursor Save does not touch the real config.
	t.Setenv("HOME", t.TempDir())
	cfg := &Config{Webhooks: []Webhook{{ID: 1, Topic: "vault.tick", URL: srv.URL, Secret: "shh"}}}
	d := quietDaemon(fc, cfg, false)
	d.RunOnce(context.Background())
	if len(bodies) != 2 {
		t.Fatalf("webhook posts = %d, want 2 (topic-filtered)", len(bodies))
	}
	for i, b := range bodies {
		if !VerifySign("shh", b, sigs[i]) {
			t.Fatalf("post %d has invalid signature", i)
		}
		if !strings.Contains(string(b), "vault.tick") {
			t.Fatalf("post %d body = %s", i, b)
		}
	}
	if cfg.LastSeenID != 9 {
		t.Fatalf("cursor = %d, want 9", cfg.LastSeenID)
	}
	// Second run: no new events beyond the cursor.
	d.RunOnce(context.Background())
	if len(bodies) != 2 {
		t.Fatalf("duplicate posts after cursor advance: %d", len(bodies))
	}
}

// TestDaemonSkipsUnfundedDelivery (v1): a pending delivery whose
// subscription escrow cannot cover the delivery reward must be
// skipped client-side — zero DeliverTo transactions, zero marks —
// so the relayer never burns gas on unpayable work.
func TestDaemonSkipsUnfundedDelivery(t *testing.T) {
	fc := &fakeChain{
		pending: []PendingDelivery{{EventID: 7, SubID: 9, Topic: "pay.topic", RewardUgnot: 50_000, SubBalance: 10_000, Funded: false}},
	}
	d := &Daemon{Cfg: &Config{}, Reader: fc, Writer: fc, Loops: Loops{Deliver: true}}
	d.deliverOnce(context.Background())
	if len(fc.delivCalls) != 0 {
		t.Fatalf("deliverCalls = %v, want none for an unfunded delivery", fc.delivCalls)
	}
	if len(fc.markCalls) != 0 {
		t.Fatalf("markCalls = %v, want none for an unfunded delivery", fc.markCalls)
	}
}
