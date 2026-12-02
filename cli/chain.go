package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// ChainClient talks to a gno.land node. Read queries (vm/qeval) go
// over plain HTTP with the standard Go transport, which honors proxy
// environment variables (http.ProxyFromEnvironment) — the lesson from
// Phase 0/1, where gnokey's custom transport ignored the proxy and
// needed a local relay. Transactions are signed and broadcast through
// the user's own gnokey (keys never leave the gnokey keybase; the
// password is fed via -insecure-password-stdin from the
// AXON_KEY_PASSWORD environment variable).
type ChainClient struct {
	cfg  *Config
	http *http.Client
}

func NewChainClient(cfg *Config) *ChainClient {
	tr := &http.Transport{Proxy: http.ProxyFromEnvironment}
	return &ChainClient{cfg: cfg, http: &http.Client{Transport: tr, Timeout: 20 * time.Second}}
}

// qevalResponse mirrors the ABCI query JSON-RPC envelope of the
// tm2 RPC server: the payload lives in ResponseBase.Data (base64).
type qevalResponse struct {
	Result struct {
		Response struct {
			ResponseBase struct {
				Data string `json:"Data"`
				Log  string `json:"Log"`
			} `json:"ResponseBase"`
			Value string `json:"Value"`
		} `json:"response"`
	} `json:"result"`
	Error *struct {
		Message string `json:"message"`
		Data    string `json:"data"`
	} `json:"error,omitempty"`
}

// QEval evaluates an expression against the core realm and returns the
// decoded printed result, e.g. `("..." string)` or `(1 int)`. It uses
// a JSON-RPC POST to abci_query (the GET form is not accepted by the
// tm2 RPC server).
func (c *ChainClient) QEval(expr string) (string, error) {
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      "axon-qeval",
		"method":  "abci_query",
		"params": map[string]any{
			"path":   "vm/qeval",
			"data":   base64.StdEncoding.EncodeToString([]byte(expr)),
			"height": "0",
			"prove":  false,
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequest(http.MethodPost, c.cfg.RPC+"/", bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return "", fmt.Errorf("qeval transport: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("qeval http status: %s", resp.Status)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	var qr qevalResponse
	if err := json.Unmarshal(body, &qr); err != nil {
		return "", fmt.Errorf("qeval decode: %w (body: %.200s)", err, body)
	}
	if qr.Error != nil {
		return "", fmt.Errorf("qeval rpc error: %s %s", qr.Error.Message, qr.Error.Data)
	}
	data := qr.Result.Response.ResponseBase.Data
	if data == "" {
		data = qr.Result.Response.Value
	}
	out, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return "", fmt.Errorf("qeval value base64: %w", err)
	}
	return string(out), nil
}

// QEvalString evaluates expr and unwraps a `( "..." string )` result
// into the raw string (used for the JSON getters).
func (c *ChainClient) QEvalString(expr string) (string, error) {
	out, err := c.QEval(expr)
	if err != nil {
		return "", err
	}
	return ParseQEvalString(out)
}

// CheckJob confirms one job's readiness with its own qeval, so a
// target whose CheckUpkeep panics fails only this call (the error),
// never the daemon's whole polling loop.
func (c *ChainClient) CheckJob(id uint64) (bool, error) {
	out, err := c.QEval(fmt.Sprintf("%s.CheckJob(%d)", c.cfg.CorePath, id))
	if err != nil {
		return false, err
	}
	// Parse strictly by prefix: the payload is arbitrary target text
	// and may itself contain "(true" — a Contains check would read a
	// not-ready job whose payload mentions "(true" as ready.
	return strings.HasPrefix(strings.TrimSpace(out), "(true bool)"), nil
}

// IsAbortError reports whether a gnokey failure was an on-chain VM
// abort — the transaction ran and the realm panicked — as opposed to
// a local or transport failure (missing password, RPC unreachable,
// timeout) where the transaction never ran. Only aborts justify
// failure accounting (ReportJobFailure / MarkDeliveryFailed); a
// network hiccup must never pause a healthy job or quarantine a
// healthy subscriber.
func IsAbortError(err error) bool {
	if err == nil {
		return false
	}
	s := err.Error()
	return strings.Contains(s, "--= Error =--") || strings.Contains(s, "panic")
}

// ParseQEvalString extracts the string from a printed qeval result of
// the form ("..." string). The inner literal is a Go-quoted string.
func ParseQEvalString(printed string) (string, error) {
	printed = strings.TrimSpace(printed)
	if !strings.HasPrefix(printed, "(") || !strings.HasSuffix(printed, ")") {
		return "", fmt.Errorf("unexpected qeval result: %.120s", printed)
	}
	inner := strings.TrimSpace(printed[1 : len(printed)-1])
	// inner looks like: "..." string   — find the closing quote of the literal.
	if !strings.HasPrefix(inner, "\"") {
		return "", fmt.Errorf("qeval result is not a string: %.120s", printed)
	}
	// Scan for the unescaped closing quote.
	for i := 1; i < len(inner); i++ {
		if inner[i] == '\\' {
			i++
			continue
		}
		if inner[i] == '"' {
			return strconv.Unquote(inner[:i+1])
		}
	}
	return "", fmt.Errorf("unterminated string in qeval result: %.120s", printed)
}

// Call runs a gnokey maketx call against the core realm and returns
// the combined output. A transaction that the chain rejects (for
// example a target that aborts) yields a non-nil error.
func (c *ChainClient) Call(fn string, args []string, sendUgnot int64) (string, error) {
	return c.callPkg(c.cfg.CorePath, fn, args, sendUgnot)
}

// CallPkg is Call against an arbitrary package path (demo realms).
func (c *ChainClient) CallPkg(pkgPath, fn string, args []string, sendUgnot int64) (string, error) {
	return c.callPkg(pkgPath, fn, args, sendUgnot)
}

func (c *ChainClient) callPkg(pkgPath, fn string, args []string, sendUgnot int64) (string, error) {
	pw := os.Getenv("AXON_KEY_PASSWORD")
	if pw == "" {
		return "", fmt.Errorf("AXON_KEY_PASSWORD is not set (needed to unlock gnokey key %q)", c.cfg.KeyName)
	}
	argv := []string{
		"maketx", "call",
		"-home", c.cfg.Keybase,
		"-remote", c.cfg.RPC,
		"-chainid", c.cfg.ChainID,
		"-gas-fee", c.cfg.GasFee,
		"-gas-wanted", strconv.FormatInt(c.cfg.GasWanted, 10),
		"-pkgpath", pkgPath,
		"-func", fn,
		"-insecure-password-stdin",
	}
	for _, a := range args {
		argv = append(argv, "-args", a)
	}
	if sendUgnot > 0 {
		argv = append(argv, "-send", strconv.FormatInt(sendUgnot, 10)+"ugnot")
	}
	argv = append(argv, c.cfg.KeyName)
	cmd := exec.Command("gnokey", argv...)
	cmd.Stdin = strings.NewReader(pw + "\n")
	out, err := cmd.CombinedOutput()
	text := string(out)
	if err != nil {
		return text, fmt.Errorf("gnokey %s failed: %w\n%s", fn, err, tail(text, 800))
	}
	if strings.Contains(text, "--= Error =--") {
		return text, fmt.Errorf("gnokey %s: transaction error\n%s", fn, tail(text, 800))
	}
	return text, nil
}

// CallResultString extracts the first ("..." string) return value
// from gnokey maketx output.
func CallResultString(out string) (string, error) {
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "(\"") {
			return ParseQEvalString(line)
		}
	}
	return "", fmt.Errorf("no string result in gnokey output: %.200s", out)
}

func tail(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}

// --- ChainWriter implementation (gnokey-backed transactions) ---

func (c *ChainClient) ExecuteJob(id uint64) (string, error) {
	out, err := c.Call("ExecuteJob", []string{strconv.FormatUint(id, 10)}, 0)
	if err != nil {
		return "", err
	}
	return CallResultString(out)
}

func (c *ChainClient) ReportJobFailure(id uint64) (string, error) {
	out, err := c.Call("ReportJobFailure", []string{strconv.FormatUint(id, 10)}, 0)
	if err != nil {
		return "", err
	}
	return CallResultString(out)
}

func (c *ChainClient) DeliverTo(eventID, subID uint64) (string, error) {
	out, err := c.Call("DeliverTo", []string{strconv.FormatUint(eventID, 10), strconv.FormatUint(subID, 10)}, 0)
	if err != nil {
		return "", err
	}
	return CallResultString(out)
}

func (c *ChainClient) MarkDeliveryFailed(eventID, subID uint64) (string, error) {
	out, err := c.Call("MarkDeliveryFailed", []string{strconv.FormatUint(eventID, 10), strconv.FormatUint(subID, 10)}, 0)
	if err != nil {
		return "", err
	}
	return CallResultString(out)
}
