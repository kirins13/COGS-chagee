# Outlet Stock

Open the English stock count, sales, delivery order and COGS workspace on the computer hosting the workbook. The first visit to [the local app](http://127.0.0.1:8765) creates the owner password. Choose an outlet and reporting month before entering data.

## Start on this computer

Double-click **Start Outlet Stock.cmd** and keep its window open while using the app. If the app is already running, open the local URL above. The original workbook is supplied separately as `private/template.xlsx`. Exports download a new workbook. For a fresh checkout, supply your own copy of the same November 2026 master template in that location.

Alternatively, with Python 3.11 or newer:

```sh
python -m venv .venv
# Activate the environment, then run
python -m pip install -r requirements.txt
python server.py
```

## Data and access

The default installation saves each outlet/month and its revision history in `private/stock.sqlite3`. Back up the private folder when the app is stopped. To use PostgreSQL on a new installation, configure `DATABASE_URL` in `.env` before the first launch. Switching databases selects a separate data store. Account and period data stay in the database originally used. Back up a PostgreSQL deployment with its database backup tools.

The app works without an external API key. Store any database credentials and service secrets in the server environment or the ignored `.env` file. Keep the original template, database, exports and TLS keys outside Git.

## Access from a phone

Complete owner setup on the computer first. For a private HTTPS deployment, run the app behind an HTTPS reverse proxy on the same host, set `APP_ORIGIN` to the public HTTPS origin in `.env`, restart the app, and configure the proxy to preserve the external Host header. Open that HTTPS address on the phone.

For direct access on trusted Wi-Fi, use a hostname or LAN IP covered by a TLS certificate trusted by the phone. Set `APP_ORIGIN` to that HTTPS origin including the port. Run the following with your computer's LAN address and certificate paths:

```sh
python server.py --listen 192.168.1.10 --port 8765 --tls-cert private/server.crt --tls-key private/server.key
```

Both devices must be able to reach that address. The default local launch listens on the computer only.
