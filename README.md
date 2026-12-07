# Source API  (source-api.auratichub.xyz)

Gets the raw HTML of a public web page. Used by the Get Page Source Code tool and by Auratic IDE.

    GET https://source-api.auratichub.xyz/v1/source?url=https://example.com&ua=desktop|mobile
    GET https://source-api.auratichub.xyz/v1/health

## Deploy (dashboard only, no command line)
1. Cloudflare dashboard > Workers & Pages > Create > Start with Hello World > name it `auratic-source` > Deploy.
2. Click Edit code, delete everything, paste the contents of `worker.js`, click Deploy.
3. Settings > Domains & Routes > Add > Custom domain > `source-api.auratichub.xyz`.
   (Your domain must use Cloudflare DNS. Cloudflare adds the DNS record and certificate by itself.)
4. Open `https://source-api.auratichub.xyz/v1/health`. You should see `{"ok":true,"service":"auratic-source"}`.
5. Add a rate limit: Security > WAF > Rate limiting rules. Path `/v1/source`, about 30 requests per minute per IP.

## Settings (Worker > Settings > Variables and Secrets)
- `ALLOWED_ORIGINS`: extra websites allowed to call it, comma separated, for example Auratic IDE's address.
- `API_KEY`: optional secret for desktop apps. They send it as the `X-Auratic-Key` header.

## Safety rules built in
Only public http and https addresses on ports 80 and 443. No localhost, IP addresses or internal names.
Every redirect is checked again. Responses are cut at 2 MB, requests time out after 10 seconds, and only text pages are returned.

## With the command line instead
    cd source
    npx wrangler deploy
