# Real-phone test (NFR-8, issue #13)

Goal: at least one iPhone and one Android, **on cellular (Wi-Fi off)**, move their bugs on the cloud projector over HTTPS. That is the Phase 1 DoD.

Time: about 20 minutes. You need: the cloud URL from `infra/deploy.sh`, a laptop for the projector, an iPhone (iOS 17+), an Android phone.

## Before you start

- [ ] `npm run cloud-check` passes against the cloud URL ([DEPLOY.md](DEPLOY.md)).
- [ ] Projector open on the laptop: `https://<fqdn>/screen/#k=<key>`. QR code shows.
- [ ] Both phones: **Wi-Fi off**, cellular on. Note carrier and signal bars.

## 1. Join from the QR code: try every scanner

The QR scanner decides which browser opens the link. Some open an in-app browser with odd behaviour. Record what happens for each.

| Phone | How you scanned | Opened in | Joined? | Joystick OK? | Notes |
|---|---|---|---|---|---|
| iPhone | Camera app | | | | |
| iPhone | Control Center code scanner | | | | |
| iPhone | Google app / Lens | | | | |
| Android | Camera app | | | | |
| Android | Google Lens | | | | |
| Android | Samsung camera / other | | | | |
| either | WhatsApp / LinkedIn / X in-app browser (send the link to yourself) | | | | |

For each in-app browser check: page fills the screen, no address bar jumping while dragging, no pull-to-refresh, no text selection or zoom on long-press, and whether the "open in your browser" tip shows.

## 2. Play

- [ ] Both bugs show on the projector with the right shape and colour.
- [ ] Joystick moves the bug smoothly; dash works.
- [ ] Felt delay thumb → projector: none / small / annoying. (`cloud-check` gives the number from a laptop.)
- [ ] Grab a token at a rack, carry it to the exit, score shows on the phone.
- [ ] Get zapped by the Guardian; respawn after ~3 s.
- [ ] Round ends: results line shows on the phone.

## 3. Break it on purpose (PH-5, PH-7)

- [ ] Lock the phone for 10 s, unlock: same bug comes back.
- [ ] Switch to another app for 30 s, come back.
- [ ] Toggle airplane mode on for 5 s, then off: reconnects to the same bug.
- [ ] Rotate the phone during play.
- [ ] Leave one phone idle on the play screen for **5+ minutes**, then move: still connected? (Catches proxy idle cut-offs.)
- [ ] Reload the page mid-round: same identity.
- [ ] **Scale to zero (auto mode only, not pinned):** keep the projector open with phones joined and no new joins for **10 minutes**. The room must survive (the projector's 45 s ping keeps it up).
- [ ] Close the projector, wait 10 minutes, then open the phone URL: note the cold-start time and whether it showed an error first.
- [ ] Type the 4-letter room code instead of scanning (when open join is on).

## 4. Record and close the issue

Paste into issue #13:

```
iPhone: <model>, iOS <ver>, <carrier>, <bars>  → OK / problems
Android: <model>, Android <ver>, <browser ver>, <carrier>, <bars> → OK / problems
In-app browsers: <table above>
5-minute idle: OK / dropped
Felt delay: ...
```

File any bug as its own issue with the `phase-1` label and link it from #13.
