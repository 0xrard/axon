package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"time"
)

// Sign computes the webhook signature header value for a payload:
// "sha256=<hex HMAC-SHA256(secret, body)>".
func Sign(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// VerifySign checks a signature header against a payload in constant time.
func VerifySign(secret string, body []byte, header string) bool {
	return hmac.Equal([]byte(Sign(secret, body)), []byte(header))
}

// Poster delivers webhook payloads with retry and exponential backoff.
// The HTTP client uses the standard transport (proxy-aware). Sleep is
// injectable for tests.
type Poster struct {
	HTTP       *http.Client
	MaxRetries int           // retries after the first attempt
	BaseDelay  time.Duration // first backoff delay; doubles each retry
	Sleep      func(time.Duration)
}

func NewPoster() *Poster {
	return &Poster{
		HTTP:       &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment}, Timeout: 10 * time.Second},
		MaxRetries: 3,
		BaseDelay:  500 * time.Millisecond,
		Sleep:      time.Sleep,
	}
}

// Post sends body to the webhook URL with the signature header,
// retrying on transport errors and 5xx responses. It returns the
// number of attempts made.
func (p *Poster) Post(w Webhook, body []byte) (int, error) {
	var lastErr error
	attempts := 0
	for i := 0; i <= p.MaxRetries; i++ {
		if i > 0 {
			p.Sleep(p.BaseDelay << (i - 1))
		}
		attempts++
		err := p.tryOnce(w, body)
		if err == nil {
			return attempts, nil
		}
		lastErr = err
		if !isRetryable(err) {
			break
		}
	}
	return attempts, lastErr
}

type httpStatusError struct{ code int }

func (e httpStatusError) Error() string { return fmt.Sprintf("webhook HTTP %d", e.code) }

func isRetryable(err error) bool {
	if se, ok := err.(httpStatusError); ok {
		return se.code >= 500
	}
	return true // transport errors are retryable
}

func (p *Poster) tryOnce(w Webhook, body []byte) error {
	req, err := http.NewRequest(http.MethodPost, w.URL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Axon-Signature", Sign(w.Secret, body))
	resp, err := p.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	return httpStatusError{code: resp.StatusCode}
}
