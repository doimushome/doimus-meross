# doimus-meross

Meross smart plugs, switches, lights, and roller shutters via the Meross local HTTP API.

## Setup

1. Install plugin: `POST /api/v1/plugins/install` with `"package": "doimushome/doimus-meross", "source": "github", "native": true`
2. Add device IPs in config (format: `ip:model`, e.g. `192.168.1.50:mss310`).

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `devices` | string[] | — | Device IPs with model (one per line) |
| `userKey` | string | — | Meross user key (optional, for signed commands) |
| `pollInterval` | int | 10 | Poll interval in seconds |

## Supported Models

| Model | Series | Type |
|---|---|---|
| MSS110, MSS210 | Basic Plug | switch |
| MSS310, MSS425, MSS620 | Energy Monitoring | outlet (`on`, `power`, `voltage`) |
| MSL100, MSL120, MSL320 | Bulbs | light (`on`, `brightness`, `color_temp`) |
| MSG100, MSG200 | Garage Door | garage_door |
| MRS100 | Roller Shutter | blind (`position`) |
| MSS510 | In-Wall Switch | switch |

Based on [homebridge-meross](https://github.com/homebridge-plugins/homebridge-meross) by homebridge-plugins (MIT).

## License

MIT — see [LICENSE.md](./LICENSE.md).
