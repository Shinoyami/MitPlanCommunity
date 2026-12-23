# MitPlan community plans

Mit plans shared by players. They show up in [MitPlan](https://github.com/Shinoyami/MitPlan) under **Mit Plan List > Community Mit Plan**, where
anybody can add one to their own plans.

To share yours, open **Mit Plan List > My Plans** in MitPlan, pick your plan and press **Upload to community plans**. No account is needed.
It appears once it is approved, or by itself after 5 days.

## For the owner

Every uploaded plan is an issue here, and GitHub mails you about it.

- **Approve or reject:** reply `approve` or `reject` to the mail or under the issue.
- **Official:** the label `official` moves a plan to Official Mit Plan. Without it, `approved` keeps it in the community list.
- **Remove:** close or delete the issue.

## How it works

- `worker/` is the upload service on Cloudflare. It posts what the plugin sends as an issue, so that the GitHub key is not in the plugin.
  It keeps a count for each address for a day, to limit uploads, and nothing else.
- `sync.py` reads the issues, checks every plan and writes `index.json` and `plans/`, which the plugin reads.
- `service.json` tells the plugin where the upload service is.

Tests: `python -m unittest`, and `bun test` in `worker/`.
