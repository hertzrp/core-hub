# Live status server

Does two jobs:

- Checks Twitch (every 10 seconds, official API when keys are set), Kick (30 seconds) and YouTube (60 seconds) and serves who is live at `/live.json`.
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
   Then from your PC: open `https://api.arecoreboys.live/live.json`. You should see JSON with each member.

7. **Point the website at it.** In `config/members.json` set
   `"liveUrl": "https://api.arecoreboys.live/live.json"` under `site`, and the same in
   `site/data.json`. Commit and Sync.

## Day to day

- Logs: `sudo journalctl -u corelive -f`
- Restart after updating files: `sudo systemctl restart corelive`
- Status: `sudo systemctl status corelive`

## Notes

- The server is reached at `api.arecoreboys.live` (an `A` record at Squarespace Domains pointing at the
  server's IP). The older `144-24-17-224.sslip.io` name also still works as a fallback. If the server's IP
  ever changes, update the `api` record in DNS (and the sslip name in the Caddyfile).
- If Twitch, Kick or YouTube block Oracle's IP, `/live.json` will show those platforms as
  `unknown`. Check it right after setup.
- The server only reads public pages and keeps no secrets. Requests are limited to 120 a minute per address.


## Optional: official Twitch API (faster live and offline)

Without this, Twitch is checked through decapi.me, which can lag 4-5 minutes. With it, Twitch is asked directly every 10 seconds (one request for all members).

1. Create a free app at https://dev.twitch.tv/console (OAuth Redirect URL must be HTTPS, for example `https://arecoreboys.live`; category Website Integration; client type Confidential; the account needs two-factor authentication on) and copy its Client ID and Client Secret.
2. On the server create `/etc/corelive.env` (root only, never in the repository). This block asks for the two values without showing the secret or saving it in the shell history:

   ```
   read -p "Client ID: " CID; read -s -p "Client Secret: " SEC; echo; printf 'TWITCH_CLIENT_ID=%s\nTWITCH_CLIENT_SECRET=%s\n' "$CID" "$SEC" | sudo tee /etc/corelive.env >/dev/null; sudo chmod 600 /etc/corelive.env; sudo chown root:root /etc/corelive.env; unset CID SEC; echo saved
   ```

   Never save the secret in a file inside the project folder (it can end up in the public repository). To rotate it, use New Secret in the Twitch console, then run the block again and `sudo systemctl restart corelive`.
3. Copy the updated service file and restart:

   ```
   sudo cp ~/core-live/server/corelive.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl restart corelive
   ```
4. Check `https://api.arecoreboys.live/health`: `twitchSource` should say `official API`. If Twitch rejects the keys it says `official API failing, using decapi.me` and shows the reason in `twitchApiLastError`. The site keeps working either way.

`TWITCH_INTERVAL_MS` (default 10000, minimum 5000) sets how often Twitch is asked.
