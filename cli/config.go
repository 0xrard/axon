package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Webhook is one registered HTTP relay target stored in the config.
type Webhook struct {
	ID     int    `json:"id"`
	Topic  string `json:"topic"`
	URL    string `json:"url"`
	Secret string `json:"secret"`
}

// Config is the axon CLI profile, stored at ~/.axon/config.json.
type Config struct {
	RPC        string    `json:"rpc"`
	ChainID    string    `json:"chainId"`
	CorePath   string    `json:"corePath"`  // core realm path, e.g. gno.land/r/<ns>/axon/v1
	VaultPath  string    `json:"vaultPath"` // demo vault realm (optional)
	SubPath    string    `json:"subPath"`   // demo sub realm (optional)
	KeyName    string    `json:"keyName"`   // gnokey key name in the keybase
	Keybase    string    `json:"keybase"`   // gnokey -home directory
	GasFee     string    `json:"gasFee"`    // e.g. "1000000ugnot"
	GasWanted  int64     `json:"gasWanted"` // e.g. 20000000
	Webhooks   []Webhook `json:"webhooks"`
	LastSeenID uint64    `json:"lastSeenId"` // durable webhook relay cursor
}

func configDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ".axon"
	}
	return filepath.Join(home, ".axon")
}

func configPath() string { return filepath.Join(configDir(), "config.json") }

// LoadConfig reads the profile; it errors clearly when init is needed.
func LoadConfig() (*Config, error) {
	raw, err := os.ReadFile(configPath())
	if err != nil {
		return nil, fmt.Errorf("no axon config at %s — run `axon init` first", configPath())
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("parsing %s: %w", configPath(), err)
	}
	return &cfg, nil
}

// Save writes the profile back (creating the directory if needed).
func (c *Config) Save() error {
	if err := os.MkdirAll(configDir(), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(), raw, 0o600)
}

// NextWebhookID returns the next free webhook id.
func (c *Config) NextWebhookID() int {
	max := 0
	for _, w := range c.Webhooks {
		if w.ID > max {
			max = w.ID
		}
	}
	return max + 1
}

// FindWebhook returns the webhook with the given id, or nil.
func (c *Config) FindWebhook(id int) *Webhook {
	for i := range c.Webhooks {
		if c.Webhooks[i].ID == id {
			return &c.Webhooks[i]
		}
	}
	return nil
}
