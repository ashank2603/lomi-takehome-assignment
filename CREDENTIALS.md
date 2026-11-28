# Demo credentials

Sign-up is disabled. These accounts are created on first boot from [`fixtures/users.json`](fixtures/users.json); every upload and review decision is recorded under the account that made it.

| Email | Password |
|---|---|
| user1@lomilabs.ai | `lomi@123` |
| user2@lomilabs.ai | `lomi@123` |

Try reviewing the invoice as **user1**, then sign out and upload `invoice-001.v2.pdf` as **user2**: the carried-over values still show user1 as the reviewer, and the document's Activity panel shows who did what.

To add an account, append `{ "email", "name", "password" }` to `fixtures/users.json` and restart the API. Existing accounts are left untouched.

These are demo credentials for evaluation. Change or remove them before using this anywhere real.
