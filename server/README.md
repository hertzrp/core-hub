# Live status server

Does two jobs:

- Checks Twitch, Kick and YouTube every 30-60 seconds and serves who is live at `/live.json`.
- Runs the full collector every 3 minutes (videos, thumbnails, subscriber and view counts) and
  serves it at `/data.json`. Change the pace with `DATA_INTERVAL_MS` (minimum 60000).

The website reads both this server's `data.json` and the copy on GitHub Pages and shows whichever is
newer, so if the server is down the site simply uses the GitHub copy. `/health` shows when each
part last ran and the last error, if any.

Updating the member list: the server reads `config/members.json` from its own `~/core-live/config`
folder, so after editing it, upload it again (`scp config/members.json ubuntu@144.24.17.224:~/core-live/config/`)
and run `sudo systemctl restart corelive`.

## One-time setup (Oracle Ubuntu server)

1. **Open the web ports in Oracle's cloud firewall.** cloud.oracle.com > Networking > Virtual Cloud
   Networks > your network > Security Lists > Default > Add Ingress Rules: source `0.0.0.0/0`,
   TCP, destination port `80`, then again for `443`.

2. **Open them on the server too** (Oracle's Ubuntu images block everything except SSH):
   ```
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
   (If `netfilter-persistent` isn't found: `sudo apt install -y iptables-persistent`.)

3. **Install Node 20 and Caddy:**
   ```
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt install -y nodejs
   sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
   sudo apt update && sudo apt install -y caddy
   node --version     # should say v20 or higher
   ```

4. **Upload the files** from a PowerShell window on your PC (not inside SSH), from the project folder:
   ```
   ssh ubuntu@144.24.17.224 "mkdir -p ~/core-live"
   scp -r server collector config ubuntu@144.24.17.224:~/core-live/
   ```

5. **Start the live server as a service:**
   ```
   sudo cp ~/core-live/server/corelive.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now corelive
   curl -s localhost:8787/health
   ```

6. **Turn on HTTPS:**
   ```
   sudo cp ~/core-live/server/Caddyfile /etc/caddy/Caddyfile
   sudo systemctl restart caddy
   ```
   Then from your PC: open `https://144-24-17-224.sslip.io/live.json`. You should see JSON with each member.

7. **Point the website at it.** In `config/members.json` set
   `"liveUrl": "https://144-24-17-224.sslip.io/live.json"` under `site`, and the same in
   `site/data.json`. Commit and Sync.

## Day to day

- Logs: `sudo journalctl -u corelive -f`
- Restart after updating files: `sudo systemctl restart corelive`
- Status: `sudo systemctl status corelive`

## Notes

- `sslip.io` is a free public service that turns `144-24-17-224.sslip.io` into the IP `144.24.17.224`,
  so Caddy can get a free certificate without you owning a domain. If the server's IP ever changes,
  update the name in the Caddyfile and `liveUrl`. A domain you own is more professional and
  independent of that service, so switch to one when CORE adopts the site.
- If Twitch, Kick or YouTube block Oracle's IP, `/live.json` will show those platforms as
  `unknown`. Check it right after setup.
- The server only reads public pages and keeps no secrets. Requests are limited to 120 a minute per address.
