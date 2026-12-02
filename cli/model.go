package main

import (
	"encoding/json"
	"strconv"
)

// Job mirrors one entry of the core realm's JobsJSON getter.
type Job struct {
	ID             uint64 `json:"id"`
	Name           string `json:"name"`
	Owner          string `json:"owner"`
	Target         string `json:"target"`
	IntervalBlocks int64  `json:"intervalBlocks"`
	RewardUgnot    int64  `json:"rewardUgnot"`
	Balance        int64  `json:"balance"`
	Paused         bool   `json:"paused"`
	Failures       int    `json:"failures"`
	MaxFailures    int    `json:"maxFailures"`
	Executions     int    `json:"executions"`
	LastRunHeight  int64  `json:"lastRunHeight"`
	NextRunHeight  int64  `json:"nextRunHeight"`
}

// Topic mirrors one entry of TopicsJSON.
type Topic struct {
	Name        string `json:"name"`
	Creator     string `json:"creator"`
	Owner       string `json:"owner"`
	OpenPublish bool   `json:"openPublish"`
	Events      uint64 `json:"events"`
	Subscribers []Sub  `json:"subscribers"`
}

// Sub mirrors one subscription entry inside TopicsJSON.
type Sub struct {
	ID          uint64 `json:"id"`
	Handler     string `json:"handler"`
	Owner       string `json:"owner"`
	Failures    int    `json:"failures"`
	MaxFailures int    `json:"maxFailures"`
	Quarantined bool   `json:"quarantined"`
	Received    uint64 `json:"received"`
	// v1 delivery economics.
	DeliveryRewardUgnot int64 `json:"deliveryRewardUgnot"`
	Balance             int64 `json:"balance"`
}

// DLQEntry mirrors one entry of DLQJSON.
type DLQEntry struct {
	EventID uint64 `json:"eventId"`
	SubID   uint64 `json:"subId"`
	Topic   string `json:"topic"`
	Source  string `json:"source"`
	Payload string `json:"payload"`
	Height  int64  `json:"height"`
}

// Event mirrors one entry of EventsSinceJSON.
type Event struct {
	ID      uint64   `json:"id"`
	Topic   string   `json:"topic"`
	Source  string   `json:"source"`
	Payload string   `json:"payload"`
	Height  int64    `json:"height"`
	Pending []uint64 `json:"pending"`
}

// PendingDelivery mirrors one entry of PendingDeliveriesJSON.
type PendingDelivery struct {
	EventID uint64 `json:"eventId"`
	SubID   uint64 `json:"subId"`
	Topic   string `json:"topic"`
	// v1 delivery economics: the subscription's per-delivery
	// reward, its funded escrow balance, and whether this delivery
	// can pay its relayer (always true when the reward is 0).
	RewardUgnot int64 `json:"rewardUgnot"`
	SubBalance  int64 `json:"subBalance"`
	Funded      bool  `json:"funded"`
}

// ChainReader is the read side the daemon depends on (fakeable in tests).
type ChainReader interface {
	Jobs() ([]Job, error)
	ReadyJobs() ([]Job, error)
	DueJobs() ([]Job, error)
	CheckJob(id uint64) (bool, error)
	PendingDeliveries() ([]PendingDelivery, error)
	EventsSince(afterID uint64) ([]Event, error)
}

// ChainWriter is the transaction side the daemon depends on.
type ChainWriter interface {
	ExecuteJob(id uint64) (string, error)
	ReportJobFailure(id uint64) (string, error)
	DeliverTo(eventID, subID uint64) (string, error)
	MarkDeliveryFailed(eventID, subID uint64) (string, error)
}

// --- typed getters on ChainClient (core realm path + ".Getter()") ---

func (c *ChainClient) Jobs() ([]Job, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".JobsJSON()")
	if err != nil {
		return nil, err
	}
	var jobs []Job
	if err := json.Unmarshal([]byte(s), &jobs); err != nil {
		return nil, err
	}
	return jobs, nil
}

func (c *ChainClient) ReadyJobs() ([]Job, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".ReadyJobsJSON()")
	if err != nil {
		return nil, err
	}
	var jobs []Job
	if err := json.Unmarshal([]byte(s), &jobs); err != nil {
		return nil, err
	}
	return jobs, nil
}

// DueJobs reads DueJobsJSON: due & funded jobs judged from core
// state only. Unlike ReadyJobs it cannot be taken down by one
// target whose CheckUpkeep panics — the daemon polls this and then
// confirms each job with CheckJob.
func (c *ChainClient) DueJobs() ([]Job, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".DueJobsJSON()")
	if err != nil {
		return nil, err
	}
	var jobs []Job
	if err := json.Unmarshal([]byte(s), &jobs); err != nil {
		return nil, err
	}
	return jobs, nil
}

func (c *ChainClient) Topics() ([]Topic, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".TopicsJSON()")
	if err != nil {
		return nil, err
	}
	var topics []Topic
	if err := json.Unmarshal([]byte(s), &topics); err != nil {
		return nil, err
	}
	return topics, nil
}

func (c *ChainClient) DLQ() ([]DLQEntry, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".DLQJSON()")
	if err != nil {
		return nil, err
	}
	var dlq []DLQEntry
	if err := json.Unmarshal([]byte(s), &dlq); err != nil {
		return nil, err
	}
	return dlq, nil
}

func (c *ChainClient) PendingDeliveries() ([]PendingDelivery, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".PendingDeliveriesJSON()")
	if err != nil {
		return nil, err
	}
	var out []PendingDelivery
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *ChainClient) EventsSince(afterID uint64) ([]Event, error) {
	s, err := c.QEvalString(c.cfg.CorePath + ".EventsSinceJSON(" + strconv.FormatUint(afterID, 10) + ")")
	if err != nil {
		return nil, err
	}
	var out []Event
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		return nil, err
	}
	return out, nil
}
