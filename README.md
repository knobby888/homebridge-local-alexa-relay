# Local Alexa Relay for Homebridge

Experimental **v0.3.0**, for Homebridge **2.6.x (or compatible 2.x newer versions)**. No extra cloud service, Alexa skill, account, API key, subscription, or external discovery service. Alexa itself still uses Amazon's services for voice processing and may require internet for setup. Device commands from the Matter bridge are routed locally.

## Which devices?

- **Existing Homebridge accessories:** selected lights (on/off, dimming, colour and colour temperature), switches, outlets, fans with writable speed, temperature/humidity/light/air-quality sensors, motion, occupancy, contact and water leak sensors. Sources must expose their local HAP API and run on this host or an explicitly approved private IPv4 LAN host. Discovers the main bridge and child bridges automatically, including Homebridge Dummy switches.
- **Native Apple Home/HomeKit-only devices:** use an optional virtual on/off switch and Apple Home automations. No re-pairing or device reset. This does not import Apple Home's database; a virtual relay is not a direct connection to the accessory.
- **Native Matter devices:** use the device's existing Apple Home sharing/pairing code to commission it into Alexa directly. No plugin is required.

Alexa's support for individual Matter device types and commissioning may vary by Echo model, region, firmware and account. The bridge is not Matter-certified. Sensors are read-only. Water leak sensors report dry/wet state through Matter’s LeakSensor device type; availability and Alexa routines vary by controller. Polling is not instantaneous, so keep original leak alerts active and do not rely on this experimental bridge as the sole water damage alarm. Real thermostats, window coverings, smoke alarms, cameras, security systems, locks, garage doors and media players are not supported by this release. Colour-capable lights must expose writable brightness and hue/saturation or colour temperature. Fans must expose writable on/active and rotation speed. Air-quality categories are approximate translations of the HomeKit qualitative scale. Do not use a virtual relay for safety-critical equipment.

## Before installing

1. Back up Homebridge using its UI. Homebridge must be 2.6 or later in the 2.x series, using a supported Node.js version (22.12+, 24 or 26 as allowed by Homebridge).
2. Check that you have an Alexa Matter-compatible Echo/controller. Keep Alexa and this child's Matter network on the same subnet with working local IPv6 and mDNS. ISP-provided IPv6 is not necessary. If using UniFi, start with both on the same IoT VLAN and no client isolation. Do not open WAN ports or expose any additional ports to the internet.
3. Use a separate child bridge for this plugin. Enable **Matter** for the child bridge in Homebridge UI. Enable **HomeKit/HAP** as well if you want automation relays or Temperature Tiles. Existing plugins/bridges need not be re-paired.

## Install

Copy the supplied npm tarball to the Homebridge host, then from the shell in the directory containing it:

```sh
npm install --prefix /var/lib/homebridge ./homebridge-local-alexa-relay-0.2.4.tgz
```

The command above is for the Homebridge Raspberry Pi APT image and should be run as the Homebridge service user in its terminal. Use the administrative install method appropriate for your Homebridge environment (in Docker, install inside the container or use the UI terminal). Restart Homebridge. Locate Local Alexa Relay in Plugins; use its settings form or add its platform configuration to the existing `platforms` array. Do not overwrite your entire config.json.

### Option A — mirror your existing Homebridge accessories

**Security:** direct mirroring uses the same local insecure HAP interface used by Homebridge UI accessory control. Anyone who can reach a source HAP port and knows its PIN can control accessories. If you already use UI accessory control it may already be enabled. If not, only enable it if you accept this reduced isolation; never expose a HAP port to the internet or untrusted VLANs. This plugin never changes that setting itself. Direct source requests are restricted to IPv4 loopback (127.0.0.1) or explicitly approved RFC1918 private IPv4 addresses. Remote HAP requests and the PIN are sent in plaintext over HTTP: use only trusted networks, restrict the source HAP ports to the relay host, and never forward them to the internet. Approval does not authenticate mDNS advertisements; reserve IPs for your Pis and verify their identity. Enabling insecure mode affects the source server, not just this plugin. If you don't want insecure mode, use Option B.

**Automatic setup (recommended):**

1. Open Local Alexa Relay settings in Homebridge UI. Discovery starts automatically and lists compatible, reachable HAP services on the main bridge and child bridges.
2. Search by name, bridge, device type or ID; tick one or several accessories in the list. Dummy switches appear as switches and are exposed to Matter as on/off outlets.
3. Click **Add selected accessories** once to add all checked devices using their original accessory names. Use **Select all shown** to tick the current search results or **Clear selection** to untick all. Ticks stay selected while searching; a refresh drops ticks for unavailable or renamed devices. You can optionally rename a device after adding it. Already-selected services are excluded from the dropdown. The selected list lets you edit names or remove devices.
4. Use **Refresh** to scan again. Offline or missing selections are retained. Nothing is exposed just by scanning. Use the normal Homebridge **Save** button and restart the plugin bridge.

Automatic sources store the configured Homebridge bridge identifier rather than its PIN or port. The plugin reads bridge configuration locally and resolves dynamic HAP ports using local mDNS advertisements matching configured bridge IDs and local interface addresses. Fixed ports are used directly. A child bridge used by this plugin is excluded; when running on the main bridge its own relay names are also excluded conservatively. If mDNS cannot find a dynamic child bridge, assign a fixed HAP port in Homebridge and retry. Discovery cannot import arbitrary native Apple Home accessories, Matter-only bridges, or HAP devices on unapproved hosts. Compatible services must be reachable and report valid values at scan time.

**Multi-Pi setup (v0.2.1):**

1. On the dedicated Alexa relay Pi, open the plugin settings and click **Refresh**. The Discovered hosts dropdown lists private IPv4 addresses advertising HAP services via mDNS. Advertisements may include non-Homebridge HAP devices; approve only your own Homebridge Pis.
2. Select your main Pi or enter its private IPv4 address manually. Enter its Homebridge PIN (not the Matter code or UI password), optionally label it, and click **Approve / update host**. Repeat for other Pis. A host is not contacted until explicitly approved in the settings.
3. The next scan reads compatible services from approved advertised bridges, including children. Search by Pi name, IP, child bridge or accessory name. Tick any number of devices, add them with their original names, optionally edit names afterward, and save.
4. If multicast discovery fails (e.g. across VLANs), add a **manual HAP port** under the approved host, using the port in the remote Homebridge configuration or child bridge settings, not the web UI port. Set fixed ports on the remote Pi if necessary. A per-bridge PIN override is optional; the host PIN is the default. For an existing automatic source, enter the corresponding bridge username/ID to preserve its selection if mDNS is unavailable. Refresh after adding or editing manual ports.
5. Restart the Alexa relay child bridge. Both Pis need IP connectivity to the HAP ports and the source bridges must allow insecure HAP accessory control. mDNS (UDP 5353) must reach the relay Pi for automatic discovery; explicit ports work without multicast. Keep IPs stable using DHCP reservations.

Remote requests are made only to explicitly approved numeric RFC1918 IPv4 addresses (10/8, 172.16/12, 192.168/16); no DNS, internet URLs, subnet scanning or IPv6 remote endpoints. Discovery uses a short mDNS browse, so a busy network may need another Refresh. PINs are stored in the relay Pi's Homebridge config; no credentials appear in discovery responses. Port-only manual selections use fixed host/port identity; automatic selections use host and HAP bridge identity. Duplicate IDs advertised across approved hosts are treated as ambiguous. Do not select relay switches created by this plugin on another Pi. The plugin cannot identify a device already exposed through an unrelated Matter bridge.

**Existing manual configuration (still supported):** Old source IDs, ports, PINs, selected device IDs, aliases and relays are preserved. When adding a device from a bridge already configured manually, the picker uses that original source instead of making a duplicate. Existing manually configured source details can be edited in Homebridge's JSON config editor. Enter the fixed HAP port and actual Homebridge PIN (not Matter port or setup code) if setting up a manual source. This example uses placeholder values — replace them.

```json
{
  "platform": "LocalAlexaRelay",
  "name": "Local Alexa Relay",
  "pollSeconds": 10,
  "sources": [
    {
      "id": "main",
      "port": 51826,
      "pin": "234-56-789",
      "devices": []
    }
  ],
  "relays": []
}
```

For manual setup only:

1. Start the plugin with an empty devices array to discover supported HAP services **without exposing them**.
2. In the Homebridge log, look for `Local source main:`. For example: `2.10 = Kitchen Lamp [DimmableLight]`.
3. Use the ID and exact original name from the log, and optionally supply a different Alexa name:
   ```json
   "devices": [
     {"deviceId": "2.10", "expectedName": "Kitchen Lamp", "name": "Kitchen Lamp"}
   ]
   ```
4. Restart the plugin child bridge. Each selected device should log `Exposed to Matter`. A mismatch in name or identity is refused, rather than inadvertently controlling a different accessory.
5. Repeat for additional sources or devices. Do **not** select any devices created by this plugin itself. Keep IDs unchanged across edits.

The plugin subscribes to readable event-capable characteristics on selected services (enabled by default in v0.2.4). HAP notifications trigger a short coalesced, validated inventory refresh on the already-approved connection. If events are unsupported, rejected, or disconnected, periodic polling (default every 10 seconds) continues and the subscription is retried after a short cooldown. Actual latency varies and brief transitions may be coalesced or missed; keep native notifications for alarms. The plugin synchronizes real state to Matter and revalidates device identity before every write. It does not perform cloud discovery or change any source pairing. Source timeouts retain existing Matter endpoint IDs; source recovery needs no re-pair. HAP write errors are returned to the Matter controller rather than treated as success. Very large bridges may benefit from a longer polling interval (up to 120 seconds).

### Optional Temperature Tiles (v0.3.0)

Create read-only dashboard thermostat tiles in Apple Home using temperature sensors from any discovered local or approved Homebridge host. The feature is inspired by the author's separate [Temperature Tile plugin](https://github.com/knobby888/homebridge-temperature-tile), which remains independent and unchanged.

1. Enable HomeKit/HAP for this plugin's child bridge; enable Matter too if using Alexa. For tiles alone, Matter is optional. Add the HAP bridge to Apple Home if not already paired.
2. Open plugin settings, approve the required hosts, and refresh. Under **Temperature Tiles**, search and choose a temperature sensor. Optionally select humidity from the same or another bridge.
3. Add a tile. The original sensor name is the default; edit the name, Celsius calibration offset or display units on the tile card. Save the settings and restart the plugin bridge.
4. In Apple Home, place the new thermostat tile in the desired room. Apple controls tile appearance; this virtual thermostat never sends heating, cooling or setpoint commands. It reports off mode and mirrors the measured temperature as its target; attempts to change the virtual controls are rejected.
5. In plugin settings, click **Refresh readings** to view the most recent reading, optional humidity, 24-hour minimum/maximum and up to seven days of local history. Samples are retained every five minutes while the temperature source is reachable. Readings are shown as stale if the source fails or updates stop. History starts fresh if a tile's sensor or calibration changes.

Tiles share discovery, live HAP events and the fallback polling interval with the relay; no additional network services, accounts, API credentials or polling loops are needed. Tile-only sources do not expose any Matter endpoint. To also expose a native temperature or humidity sensor to Alexa, select that sensor separately in Compatible accessories. Native Alexa device support depends on the Echo/controller. Virtual thermostat tiles are HAP-only, not Matter thermostats. A temperature sensor can be used by only one tile. For a sensor replacement, remove and re-add the tile after confirming the new accessory identity. Original Apple Home accessories, Matter IDs and existing relay settings are unchanged. Existing standalone Temperature Tile settings/history are not automatically imported.

Local history is stored in `local-alexa-relay-tiles.json` in the Homebridge storage directory; it contains readings and sensor references but no PINs. It is not uploaded and is included in backups of that directory. The plugin does not change source bridge security settings. For tile-only use, the same approved-host and UI accessory control rules apply.

## Option B — native Apple Home-only accessories

No insecure mode is needed if you use only relays. Enable HomeKit/HAP and Matter for the plugin child bridge. Example:

```json
{
  "platform": "LocalAlexaRelay",
  "name": "Local Alexa Relay",
  "sources": [],
  "relays": [
    {"id": "hall-lamp", "name": "Hall Lamp Alexa"}
  ]
}
```

1. Pair the plugin child bridge's **HomeKit** QR code with Apple Home, if not already paired.
2. Add two Apple Home automations: **When an accessory is controlled**, select the relay switch. When it turns on, turn the real Hall Lamp on; when it turns off, turn the lamp off. Ensure an Apple Home hub is active and test both automations.
3. Pair its **Matter** QR code with Alexa, not the HomeKit QR code. Name the Alexa device as desired.
4. Optional: add separate automations so the actual lamp's on/off changes update the relay switch (if Apple Home offers the accessory as a trigger). Test to ensure no unintended automation loops. Without reverse automations the relay represents the last requested state, not verified actual state; it won't know if the Apple Home automation failed. Relay switches persist their logical state across restarts and are never deliberately toggled at startup. Brightness and colour are not available through these relays.

### Pair Alexa

From Homebridge UI, open the plugin child bridge's Matter pairing section. In Alexa, add a Matter device using the Matter QR code or setup code from Homebridge. Use the controller's supported commissioning workflow. If the same Matter bridge has already been paired to another controller, open a new Matter commissioning window / sharing code. Do not scan the HomeKit code into Alexa. Allow time for Alexa to discover the bridged endpoints; some may appear as plugs/lights or not be exposed by Alexa. Test a single endpoint before adding more.

## Troubleshooting & rollback

- No source devices: verify HAP port, PIN, IPv4 listener, UI accessory control, Homebridge logs and approved host IP. If on a separate Pi, check firewall reachability and mDNS, or add its fixed manual HAP port. This is deliberately not a general-purpose network scanner.
- No Alexa devices: check Matter is enabled on the plugin child bridge, its QR code is correct, the Echo is compatible, IPv6 and mDNS work on the IoT VLAN and there is no AP client isolation. Uncertified bridges may be rejected by Alexa.
- Devices are duplicated: do not pair another plugin's existing Matter endpoint and its local mirror to the same Alexa account. Delete the duplicate from Alexa, then remove it from this plugin's device selection.
- A device changes identity/capability after a Homebridge reset: remove its selection, restart the plugin bridge, inspect the new discovery list, and add it again. Alexa may assign it a new endpoint and routines may need to be rebuilt.
- Removing a relay/device selection removes only this plugin's endpoint the next time it starts. Source device and Apple Home pairings are untouched. Remove automations referencing the virtual switch.
- To roll back: delete the **Local Alexa Relay** child bridge from Alexa (and Apple Home if you paired its relay switches), remove the platform block from config, uninstall with `sudo npm uninstall -g homebridge-local-alexa-relay` and restart Homebridge. Restore previous UI accessory-control setting if you changed it solely for this plugin.

## Upgrade and rollback from 0.1.0

Back up Homebridge first. Test 0.2.1 on a development branch or a backed-up installation before publishing to stable. Existing manual selections keep the same UUID derivation and are not migrated automatically. New automatic sources use a stable bridge ID; their port is resolved at runtime. To revert to 0.1.0, restore the pre-upgrade Homebridge configuration and reinstall 0.1.0. Automatic sources introduced by 0.2.0 are not understood by 0.1.0; do not simply downgrade with them still configured. Renaming a previously exposed device is applied on restart, but Alexa may retain its own cached or user-defined name. Duplicate prevention covers selections in this plugin, not endpoints already commissioned through another Matter bridge.

## Live updates and additional profiles

- **Live accessory updates** in settings enables HAP event notifications. No new cloud service, external account, or dependency is required. Logs identify active event subscriptions and polling fallback. The event connection is limited to loopback or the same approved private host and PIN; it registers notifications only, never writes device values. Events use the same plaintext insecure HAP network as existing direct mirroring.
- **Fallback state refresh interval** controls periodic inventory reconciliation and recovery. **Startup discovery delay** (0–60 seconds; default 0) lets busy plugins initialize before the first source scan.
- New colour-capable lights selected through the picker use native Matter colour profiles (hue/saturation and/or colour-temperature where supported). Existing selected dimmers remain dimmers to preserve cached device types and IDs. To intentionally change an existing device type, remove that device, save and restart to remove its old endpoint, then select it again and save/restart; this can require rebuilding Alexa routines. Colour changes use immediate HAP writes, not transition fades or XY commands. Hue/saturation and temperature bounds are validated before writes.
- Native fans expose on/off and percentage control where both HAP Active/On and RotationSpeed are writable. No unsupported auto/smart modes are advertised. Occupancy uses Homebridge's native MotionSensor occupancy device type; lux is logarithmically converted; air quality maps qualitative levels approximately.

## Changelog

### 0.2.4

- Event-triggered state refresh with bounded TCP event parsing, subscription recovery and periodic polling fallback.
- Optional startup delay and live-update toggle.
- Added ambient light, occupancy and air-quality sensors, speed-controllable fans, and explicit colour profiles for new compatible bulbs.
- Existing device IDs, names, profiles and multi-host approval preserved. Changes verified using HAP simulator sockets and Matter API doubles; real Alexa device support and LAN event delivery still need testing.

### 0.2.3

- Discover HAP LeakSensor services and expose them as native Matter water leak detectors.
- Synchronize dry/wet state without sending writes to sensors; invalid or unavailable state is not treated as dry.
- Keep existing selections, names, multi-Pi discovery and bulk selection unchanged.

### 0.2.2

- Multi-select accessory checklist with select-all-shown, clear selection and a selected count.
- Batch add using original accessory names; existing custom names and IDs are preserved.
- Search across hosts without losing checked items; unavailable or renamed pending choices are cleared on refresh.

### 0.2.1

- LAN mDNS candidate discovery, explicit private IPv4 approval, host PINs and per-bridge overrides.
- Remote main and child bridge discovery, manual fixed HAP port and optional bridge ID fallback.
- Search by host label/IP; host-aware source matching, duplicate prevention and retained offline selections.
- Existing same-host automatic and manual source IDs are unchanged. Restore pre-upgrade config and reinstall 0.2.0 to roll back remote sources.

### 0.2.0

- Automatic local HAP discovery of the main bridge and compatible child bridges, with fixed and dynamic port resolution.
- Searchable accessory dropdown, refresh, explicit selection/removal and custom names.
- Dummy switch support in discovery; duplicate selection protection and preservation of old source IDs.
- Existing Apple Home automation relays and manual source configuration unchanged.
- Local-only discovery, no cloud service or Alexa skill.

## Development

```sh
npm test
npm run check
npm pack
```

This project is experimental, not certified by Apple, Amazon or the CSA. Automated tests use a local HAP simulator, simulated mDNS responses and Matter API doubles. Tests cover legacy behavior, child bridge discovery, selection, duplicates, dummy switches and port changes. A separate v0.1.0 Homebridge 2.6.0 integration test confirmed real HAP light reads/writes, registration of all seven supported Matter service types plus a virtual relay, and persistence of relay state across restart. The test environment required a loopback-only interface shim and could not perform LAN multicast commissioning. Live LAN mDNS, the Homebridge UI host integration, actual Echo/Alexa commissioning and Apple Home automation commissioning for v0.2.1 have not been tested; LAN routing tests use mocked discovery and a loopback HAP simulator. Test on a real Homebridge installation before merging the development branch. No warranty. Never connect a safety-critical appliance to an automation relay.

References: [Homebridge Matter documentation](https://developers.homebridge.io/homebridge/), [Homebridge UI accessory control](https://github.com/homebridge/homebridge-config-ui-x/wiki/Enabling-Accessory-Control), [Homebridge pairing](https://github.com/homebridge/homebridge/wiki/Connecting-Homebridge-To-HomeKit).
