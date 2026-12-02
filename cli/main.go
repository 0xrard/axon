package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const usage = `axon — CLI & daemon for the axon keeper + event bus (gno.land)

Usage:
  axon init [--rpc URL] [--chain-id ID] [--core PATH] [--vault PATH] [--sub PATH]
            [--key NAME] [--keybase DIR] [--gas-fee FEE] [--gas-wanted N]
  axon job list
  axon job inspect <id>
  axon job fund <id> --amount <ugnot>
  axon job trigger <id>
  axon job pause <id>
  axon job resume <id>
  axon job withdraw <id>
  axon job claim
  axon job allow-relayer <id> --relayer <addr>
  axon job remove-relayer <id> --relayer <addr>
  axon topic list
  axon topic create <topic> --owner <addr> [--open=false]
  axon topic publish <topic> --payload <text>
  axon topic allow-pub <topic> --publisher <pkgpath|addr>
  axon topic revoke-pub <topic> --publisher <pkgpath|addr>
  axon topic set-open <topic> --open <true|false>
  axon topic dlq
  axon topic reset <sub-id>
  axon topic unsubscribe <sub-id>
  axon sub fund <sub-id> --amount <ugnot>
  axon sub withdraw <sub-id>
  axon sub allow-relayer <sub-id> --relayer <addr>
  axon sub remove-relayer <sub-id> --relayer <addr>
  axon webhook add --topic <t> --url <u> --secret <s>
  axon webhook list
  axon webhook test <id>
  axon daemon run [--poll-interval 5s] [--enable-keeper] [--enable-deliver]
                  [--enable-webhooks] [--dry-run]

Transactions are signed by gnokey; set AXON_KEY_PASSWORD for the
configured key. Reads (vm/qeval) and webhook posts use the standard
Go HTTP transport (proxy-aware).`

func main() {
	if len(os.Args) < 2 {
		fmt.Println(usage)
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "init":
		err = cmdInit(os.Args[2:])
	case "job":
		err = cmdJob(os.Args[2:])
	case "topic":
		err = cmdTopic(os.Args[2:])
	case "sub":
		err = cmdSub(os.Args[2:])
	case "webhook":
		err = cmdWebhook(os.Args[2:])
	case "daemon":
		err = cmdDaemon(os.Args[2:])
	case "-h", "--help", "help":
		fmt.Println(usage)
	default:
		fmt.Println(usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func loadClient() (*Config, *ChainClient, error) {
	cfg, err := LoadConfig()
	if err != nil {
		return nil, nil, err
	}
	return cfg, NewChainClient(cfg), nil
}

func cmdInit(args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	home, _ := os.UserHomeDir()
	rpc := fs.String("rpc", "http://127.0.0.1:26657", "node RPC endpoint")
	chainID := fs.String("chain-id", "dev", "chain ID")
	core := fs.String("core", "", "core realm path (gno.land/r/<ns>/axon/v1)")
	vault := fs.String("vault", "", "demo vault realm path")
	sub := fs.String("sub", "", "demo sub realm path")
	key := fs.String("key", "", "gnokey key name")
	keybase := fs.String("keybase", home+"/.config/gno", "gnokey home directory")
	gasFee := fs.String("gas-fee", "1000000ugnot", "gas fee per tx")
	gasWanted := fs.Int64("gas-wanted", 20000000, "gas wanted per tx")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, _ := LoadConfig() // keep existing webhooks/cursor on re-init
	if cfg == nil {
		cfg = &Config{}
	}
	cfg.RPC, cfg.ChainID = *rpc, *chainID
	if *core != "" {
		cfg.CorePath = *core
	}
	if *vault != "" {
		cfg.VaultPath = *vault
	}
	if *sub != "" {
		cfg.SubPath = *sub
	}
	if *key != "" {
		cfg.KeyName = *key
	}
	cfg.Keybase, cfg.GasFee, cfg.GasWanted = *keybase, *gasFee, *gasWanted
	if err := cfg.Save(); err != nil {
		return err
	}
	fmt.Println("config written to", configPath())
	return nil
}

// printCallResult shows the first parenthesized return line of gnokey
// output, or OK when the call returned nothing.
func printCallResult(out string) {
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "(") && strings.HasSuffix(line, ")") {
			fmt.Println(line)
			return
		}
	}
	fmt.Println("OK")
}

func cmdJob(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("job: missing subcommand (list|inspect|fund|trigger|pause|resume|withdraw|claim|allow-relayer|remove-relayer)")
	}
	cfg, client, err := loadClient()
	if err != nil {
		return err
	}
	_ = cfg
	switch args[0] {
	case "list":
		jobs, err := client.Jobs()
		if err != nil {
			return err
		}
		for _, j := range jobs {
			state := "active"
			if j.Paused {
				state = "PAUSED"
			}
			fmt.Printf("#%d %-16s balance=%d reward=%d exec=%d failures=%d/%d %s\n",
				j.ID, j.Name, j.Balance, j.RewardUgnot, j.Executions, j.Failures, j.MaxFailures, state)
		}
		return nil
	case "inspect":
		if len(args) < 2 {
			return fmt.Errorf("job inspect: missing <id>")
		}
		id, err := strconv.ParseUint(args[1], 10, 64)
		if err != nil {
			return err
		}
		jobs, err := client.Jobs()
		if err != nil {
			return err
		}
		for _, j := range jobs {
			if j.ID == id {
				raw, _ := json.MarshalIndent(j, "", "  ")
				fmt.Println(string(raw))
				chk, err := client.QEval(cfg.CorePath + ".CheckJob(" + args[1] + ")")
				if err == nil {
					fmt.Println("CheckJob:", strings.TrimSpace(chk))
				}
				return nil
			}
		}
		return fmt.Errorf("job %d not found", id)
	case "fund":
		fs := flag.NewFlagSet("job fund", flag.ContinueOnError)
		amount := fs.Int64("amount", 0, "amount in ugnot")
		if len(args) < 2 {
			return fmt.Errorf("job fund: missing <id>")
		}
		id := strconv.FormatUint(mustUint(args[1]), 10)
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *amount <= 0 {
			return fmt.Errorf("job fund: --amount must be > 0")
		}
		out, err := client.Call("FundJob", []string{id}, *amount)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "trigger":
		if len(args) < 2 {
			return fmt.Errorf("job trigger: missing <id>")
		}
		res, err := client.ExecuteJob(mustUint(args[1]))
		if err != nil {
			return err
		}
		fmt.Println(res)
		return nil
	case "pause":
		if len(args) < 2 {
			return fmt.Errorf("job pause: missing <id>")
		}
		out, err := client.Call("PauseJob", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "resume":
		if len(args) < 2 {
			return fmt.Errorf("job resume: missing <id>")
		}
		out, err := client.Call("ResumeJob", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "withdraw":
		if len(args) < 2 {
			return fmt.Errorf("job withdraw: missing <id>")
		}
		out, err := client.Call("WithdrawJob", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "claim":
		out, err := client.Call("ClaimRewards", nil, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "allow-relayer", "remove-relayer":
		if len(args) < 2 {
			return fmt.Errorf("job %s: missing <id>", args[0])
		}
		fs := flag.NewFlagSet("job "+args[0], flag.ContinueOnError)
		relayer := fs.String("relayer", "", "relayer address")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *relayer == "" {
			return fmt.Errorf("job %s: --relayer is required", args[0])
		}
		fn := "AddJobRelayer"
		if args[0] == "remove-relayer" {
			fn = "RemoveJobRelayer"
		}
		out, err := client.Call(fn, []string{strconv.FormatUint(mustUint(args[1]), 10), *relayer}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	}
	return fmt.Errorf("job: unknown subcommand %q", args[0])
}

func mustUint(s string) uint64 {
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		fmt.Fprintln(os.Stderr, "error: invalid id", s)
		os.Exit(2)
	}
	return v
}

func cmdTopic(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("topic: missing subcommand (list|create|publish|allow-pub|revoke-pub|set-open|dlq|reset|unsubscribe)")
	}
	_, client, err := loadClient()
	if err != nil {
		return err
	}
	switch args[0] {
	case "list":
		topics, err := client.Topics()
		if err != nil {
			return err
		}
		for _, t := range topics {
			mode := "ACL"
			if t.OpenPublish {
				mode = "OPEN"
			}
			fmt.Printf("%s [%s] — %d events, %d subscribers\n", t.Name, mode, t.Events, len(t.Subscribers))
			for _, s := range t.Subscribers {
				fmt.Printf("  sub #%d %s received=%d failures=%d/%d quarantined=%v balance=%d reward/delivery=%d\n",
					s.ID, s.Handler, s.Received, s.Failures, s.MaxFailures, s.Quarantined, s.Balance, s.DeliveryRewardUgnot)
			}
		}
		return nil
	case "publish":
		fs := flag.NewFlagSet("topic publish", flag.ContinueOnError)
		payload := fs.String("payload", "", "event payload")
		if len(args) < 2 {
			return fmt.Errorf("topic publish: missing <topic>")
		}
		topic := args[1]
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		out, err := client.Call("Publish", []string{topic, *payload}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "dlq":
		dlq, err := client.DLQ()
		if err != nil {
			return err
		}
		for _, e := range dlq {
			fmt.Printf("event %d -> sub %d on %s (height %d): %s\n", e.EventID, e.SubID, e.Topic, e.Height, e.Payload)
		}
		if len(dlq) == 0 {
			fmt.Println("(dlq empty)")
		}
		return nil
	case "reset":
		if len(args) < 2 {
			return fmt.Errorf("topic reset: missing <sub-id>")
		}
		out, err := client.Call("ResetCircuit", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "unsubscribe":
		if len(args) < 2 {
			return fmt.Errorf("topic unsubscribe: missing <sub-id>")
		}
		out, err := client.Call("Unsubscribe", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "create":
		if len(args) < 2 {
			return fmt.Errorf("topic create: missing <topic>")
		}
		fs := flag.NewFlagSet("topic create", flag.ContinueOnError)
		owner := fs.String("owner", "", "topic owner address")
		open := fs.Bool("open", true, "open publishing (false = ACL-restricted)")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *owner == "" {
			return fmt.Errorf("topic create: --owner is required")
		}
		out, err := client.Call("CreateTopic", []string{args[1], *owner, strconv.FormatBool(*open)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "allow-pub", "revoke-pub":
		if len(args) < 2 {
			return fmt.Errorf("topic %s: missing <topic>", args[0])
		}
		fs := flag.NewFlagSet("topic "+args[0], flag.ContinueOnError)
		pub := fs.String("publisher", "", "publisher pkgpath or address")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *pub == "" {
			return fmt.Errorf("topic %s: --publisher is required", args[0])
		}
		fn := "AllowPublisher"
		if args[0] == "revoke-pub" {
			fn = "RevokePublisher"
		}
		out, err := client.Call(fn, []string{args[1], *pub}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "set-open":
		if len(args) < 2 {
			return fmt.Errorf("topic set-open: missing <topic>")
		}
		fs := flag.NewFlagSet("topic set-open", flag.ContinueOnError)
		open := fs.String("open", "", "true or false")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *open != "true" && *open != "false" {
			return fmt.Errorf("topic set-open: --open must be true or false")
		}
		out, err := client.Call("SetTopicOpen", []string{args[1], *open}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	}
	return fmt.Errorf("topic: unknown subcommand %q", args[0])
}

func cmdSub(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("sub: missing subcommand (fund|withdraw|allow-relayer|remove-relayer)")
	}
	_, client, err := loadClient()
	if err != nil {
		return err
	}
	switch args[0] {
	case "fund":
		if len(args) < 2 {
			return fmt.Errorf("sub fund: missing <sub-id>")
		}
		fs := flag.NewFlagSet("sub fund", flag.ContinueOnError)
		amount := fs.Int64("amount", 0, "ugnot to send")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *amount <= 0 {
			return fmt.Errorf("sub fund: --amount must be > 0")
		}
		out, err := client.Call("FundSub", []string{strconv.FormatUint(mustUint(args[1]), 10)}, *amount)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "withdraw":
		if len(args) < 2 {
			return fmt.Errorf("sub withdraw: missing <sub-id>")
		}
		out, err := client.Call("WithdrawSub", []string{strconv.FormatUint(mustUint(args[1]), 10)}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	case "allow-relayer", "remove-relayer":
		if len(args) < 2 {
			return fmt.Errorf("sub %s: missing <sub-id>", args[0])
		}
		fs := flag.NewFlagSet("sub "+args[0], flag.ContinueOnError)
		relayer := fs.String("relayer", "", "relayer address")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *relayer == "" {
			return fmt.Errorf("sub %s: --relayer is required", args[0])
		}
		fn := "AddSubRelayer"
		if args[0] == "remove-relayer" {
			fn = "RemoveSubRelayer"
		}
		out, err := client.Call(fn, []string{strconv.FormatUint(mustUint(args[1]), 10), *relayer}, 0)
		if err != nil {
			return err
		}
		printCallResult(out)
		return nil
	}
	return fmt.Errorf("sub: unknown subcommand %q", args[0])
}

func cmdWebhook(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("webhook: missing subcommand (add|list|test)")
	}
	cfg, _, err := loadClient()
	if err != nil {
		return err
	}
	switch args[0] {
	case "add":
		fs := flag.NewFlagSet("webhook add", flag.ContinueOnError)
		topic := fs.String("topic", "", "topic to relay")
		url := fs.String("url", "", "target URL")
		secret := fs.String("secret", "", "HMAC secret")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if *topic == "" || *url == "" || *secret == "" {
			return fmt.Errorf("webhook add: --topic, --url and --secret are all required")
		}
		if !strings.HasPrefix(*url, "http://") && !strings.HasPrefix(*url, "https://") {
			return fmt.Errorf("webhook add: --url must start with http:// or https://")
		}
		w := Webhook{ID: cfg.NextWebhookID(), Topic: *topic, URL: *url, Secret: *secret}
		cfg.Webhooks = append(cfg.Webhooks, w)
		if err := cfg.Save(); err != nil {
			return err
		}
		fmt.Printf("webhook #%d added: %s -> %s\n", w.ID, w.Topic, w.URL)
		return nil
	case "list":
		for _, w := range cfg.Webhooks {
			fmt.Printf("#%d %s -> %s\n", w.ID, w.Topic, w.URL)
		}
		if len(cfg.Webhooks) == 0 {
			fmt.Println("(no webhooks)")
		}
		return nil
	case "test":
		if len(args) < 2 {
			return fmt.Errorf("webhook test: missing <id>")
		}
		w := cfg.FindWebhook(int(mustUint(args[1])))
		if w == nil {
			return fmt.Errorf("webhook %s not found", args[1])
		}
		ev := Event{ID: 0, Topic: w.Topic, Source: "axon-cli-test", Payload: "test", Height: 0}
		body, _ := json.Marshal(ev)
		attempts, err := NewPoster().Post(*w, body)
		if err != nil {
			return fmt.Errorf("webhook test failed after %d attempts: %w", attempts, err)
		}
		fmt.Printf("webhook #%d test ok (%d attempt(s))\n", w.ID, attempts)
		return nil
	}
	return fmt.Errorf("webhook: unknown subcommand %q", args[0])
}

func cmdDaemon(args []string) error {
	if len(args) < 1 || args[0] != "run" {
		return fmt.Errorf("daemon: only `daemon run` is supported")
	}
	fs := flag.NewFlagSet("daemon run", flag.ContinueOnError)
	interval := fs.Duration("poll-interval", 5*time.Second, "poll interval")
	keeper := fs.Bool("enable-keeper", false, "enable keeper loop")
	deliver := fs.Bool("enable-deliver", false, "enable delivery loop")
	webhooks := fs.Bool("enable-webhooks", false, "enable webhook loop")
	dryRun := fs.Bool("dry-run", false, "compute actions without sending anything")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if !*keeper && !*deliver && !*webhooks {
		return fmt.Errorf("daemon run: enable at least one loop (--enable-keeper/--enable-deliver/--enable-webhooks)")
	}
	cfg, client, err := loadClient()
	if err != nil {
		return err
	}
	d := &Daemon{
		Reader: client,
		Writer: client,
		Poster: NewPoster(),
		Cfg:    cfg,
		Loops:  Loops{Keeper: *keeper, Deliver: *deliver, Webhooks: *webhooks},
		DryRun: *dryRun,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	d.Run(ctx, *interval)
	return nil
}
