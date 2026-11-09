# DiveTen — one-time setup

Account steps that code cannot do. They use the personal Cloudflare account, the one `721probe`
uses. Do them once, in this order, before the first deploy. Only the D1 id goes in git, in
`wrangler.jsonc`; it is not a secret.

The steps use the dashboard, so the wrangler login on this machine stays as it is.

## 1. D1 database

Dashboard → Storage & Databases → D1 SQLite Database → Create → name `diveten`. Copy its Database ID
into `wrangler.jsonc`, under `d1_databases`, as `database_id`.

## 2. R2 bucket

Dashboard → R2 Object Storage. If R2 is off for the account, activate it first: the checkout costs
$0 a month and bills only usage above the free allowance to the payment method on file. Then Create
bucket → name `diveten-raw`, location Automatic, storage class Standard. The bucket stays private:
no public `r2.dev` URL and no custom domain on it.

## 3. API token for CI

Dashboard → My Profile → API Tokens → Create Token → Start from scratch → Start with an Account
policy:

- Name: `GHA 725 diveten deploy`.
- Account: the personal account only (not "All accounts").
- Permissions: Workers Scripts · Edit; D1 · Edit; Workers R2 Storage · Edit.
- Expiration: none.

Keep it separate from `CF_API_TOKEN`, which deploys the Pages projects.

## 4. GitHub secret

```bash
gh secret set DIVETEN_CF_API_TOKEN -R DenIrkhin/005ultra
```

`CF_ACCOUNT_ID` already exists. From then on, every push to `main` that touches `725perfect10/`
runs `725perfect10-deploy.yml`. The Worker's URL, `https://diveten.<subdomain>.workers.dev`, is in
that run's log.

Check: `curl -s https://diveten.<subdomain>.workers.dev/api/health` prints `"ok":true`.

## 5. Custom domain

A Worker custom domain needs the hostname's zone on Cloudflare. `i-den.click` already uses
Cloudflare name servers (`dig +short NS i-den.click` prints two `*.ns.cloudflare.com` names), so
there is no Route 53 step.

1. Dashboard → Workers & Pages → `diveten` → Domains tab → Add Domain → pick the zone
   `i-den.click` → Subdomain `diveten`, Enable for Production → Add domain. Cloudflare creates the
   DNS record and the certificate.
2. Wait until the dashboard shows the domain as active. For a few minutes the first requests can
   fail with a certificate error while the certificate is issued.

Check: `curl -s https://diveten.i-den.click/api/health` prints `"ok":true`.

Undo: remove the custom domain on the same dashboard page. The `workers.dev` URL keeps working.
