# MitPlan community plans

Mit plans shared by players. They show up in [MitPlan](https://github.com/Shinoyami/MitPlan) under **Mit Plan List > Community Mit Plan**, where
anybody can add one to their own plans.

To share yours, open **Mit Plan List > My Plans** in MitPlan, pick your plan and press **Upload to community plans**. No account is needed, and
your name is optional. The plan is in the list about a minute later, and you can change or delete it at any time. Everybody can upload one plan a day for
each fight, and has one vote for every plan.

## For the owner

Every uploaded plan is an issue here, and GitHub mails you about it. You get another mail when more than 60% of a plan's votes are downvotes,
once it has 5 votes, and again whenever the downvotes have doubled.

- **Remove a plan:** reply `remove` to a mail or under the issue, or close or delete the issue.
- **Official:** the label `official` moves a plan to Official Mit Plan.

## How it works

- `worker/` is the service on Cloudflare. It posts what the plugin sends as an issue, so that the GitHub key is not in the plugin, and counts
  votes and downloads. There are no accounts: each plugin makes a random key. The service keeps only a hash of the key and a salted hash of the address, to know
  whose plan or vote it is and to count everybody once.
- `sync.py` reads the issues, checks every plan and writes `index.json` and `plans/`.
- `service.json` tells the plugin where the service is.

Tests: `python -m unittest`, and `bun test` in `worker/`.
