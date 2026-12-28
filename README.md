# Local Alexa Relay for Homebridge

Experimental **v0.4.8**, for Homebridge **2.6.x (or compatible 2.x newer versions)**. No extra cloud service, Alexa skill, account, API key, subscription, or external discovery service. Alexa itself still uses Amazon's services for voice processing and may require internet for setup. Device commands from the Matter bridge are routed locally.

## Reliability and safety hardening (v0.4.8)

- Commands must begin their physical write within five seconds of receipt, including any queue wait, discovery and identity validation. A command that expires before sending is rejected rather than executed later. Each source allows at most 64 outstanding commands; overflow is rejected explicitly. A write that has already been sent retains its existing HAP timeout and is never automatically repeated.
- Health command timing now includes queue wait, and shows the number of pre-send expirations and queue-overflow rejections.
- Malformed or duplicate accessory, service or characteristic IDs cause an inventory to be rejected before controlling any accessory on that source. Only a valid empty HAP 204 or a complete, unambiguous successful characteristic response acknowledges a write.
- If the source watchdog detects a stalled refresh, local Health marks readings unavailable and the relay attempts to mark its Matter endpoints unreachable independently of the stalled queue. Per-endpoint reachability updates are serialized and coalesced so a simultaneous validated recovery can restore reachability without competing writes. If Homebridge's own Matter API is stalled, reachability updates may still be delayed; this does not restart Homebridge or replay commands.
- All 68 automated tests passed, including 2,000 ordered simulated dummy-switch commands, five-second temperature fallback, command deadline, write acknowledgement, duplicate identity and stale-source recovery regressions. These tests are not a guarantee of Alexa, LAN, device or physical alarm availability.

Existing endpoint UUIDs, pairing, sensor refresh intervals, temperature rounding and local-only operation are unchanged. No new configuration is required.

## Experimental smoke and carbon monoxide monitoring (v0.4.7)

**Supplementary monitoring only.** This plugin is not a certified life-safety system. Keep your physical smoke and CO alarms, their audible alerts and original manufacturer notifications active. Never depend on Alexa, Homebridge or the relay for emergency alerts.

- Discover compatible HomeKit/HAP Smoke Sensor and Carbon Monoxide Sensor services, including X-Sense accessories if their source plugin exposes them as those service types. Select the desired devices in **Add devices**, save and restart the relay child bridge.
- Homebridge 2.6's native `SmokeSensor` Matter type uses the Smoke CO Alarm cluster (0x005C), with smoke-only or CO-only capability inferred from the declared state. A combined detector that exposes separate HAP services creates separate Matter endpoints. No fake switches or new HAP endpoints are created.
- A validated detected value is published as Critical; a validated clear reading is published as Normal. Direct reads, live HAP notifications where supported, and a five-second fallback poll apply to selected alarm sources. This is not a guaranteed alert latency. Failed, invalid or unhealthy clear readings are never converted to a normal alarm reading; the previous Matter alarm state is retained and reachability is marked unavailable. A valid positive detection is not hidden by a concurrent fault. Direct alarm reads are required: no stale inventory fallback. Low battery and fault flags are included when readable on the selected service; absent battery data is unknown, not a verified good battery. Separate battery services, CO concentration, testing and muting are not relayed.
- **Health** displays the last validated source state, age, low battery (when reported) and availability. After a restart the reading is unknown until validated. Homebridge's native cluster may include mandatory default fields not supplied by the original source; they are not verified health readings.
- The relay has no alarm mute, silence, test or physical control handlers. The Homebridge 2.6 Matter API is used for state updates; this version does not implement separate Matter alarm event emission. Alexa's discovery, notification and routine support for bridged alarms has **not** been verified on real Echo hardware; local state updates do not guarantee an Alexa notification. Test only with the manufacturer's approved test procedure and do not rely on these experimental features for safety.
- Development verification: 62 automated regression tests, plus isolated offline registration and state readback using actual Homebridge 2.6.0 / Matter.js 0.18.2, passed. Matter.js warns that a required PowerSource component is absent. Rather than invent a battery or mains profile, this version does not advertise an unverified power source; a strict controller may reject the endpoint. This is a known experimental limitation alongside unverified Alexa notifications and routines.
- Existing selections, UUIDs, commissioning data, settings and temperature rounding remain unchanged. No npm publication or GitHub changes are required for local testing.

## Known issue: Alexa temperature sensor update threshold (standard Alexa and Alexa+)

**Observed upstream reporting discrepancy: Alexa may retain an older temperature despite receiving the correct Matter reading.**

Testing on 26 December 2026 reproduced this with standard Alexa and Alexa+, with both Local Alexa Relay and NorthernMan54/homebridge-alexa. Directly connected Alexa sensors were reported to behave correctly. The Alexa app also rounded temperatures to 0.5 °C increments on the test installation; spoken readings had finer precision but sometimes differed from the true reading. These are separate observations.

A separate, Matter-only virtual temperature sensor (no source discovery, HAP polling or relay code) reproduced the issue. Changes around 0.5 °C or greater appeared to update Alexa, while smaller changes could remain stale. This is an observed threshold, not a documented Amazon setting or a universal guarantee.

### Verified Matter evidence

With Homebridge 2.6.0 and Matter.js 0.18.2, a controlled change from 20.60 °C to 20.70 °C produced these results:

| Stage | Value |
| --- | --- |
| Diagnostic source | 20.70 °C |
| Local Matter readback | 20.70 °C |
| Outbound Matter Temperature Measurement (0x0402), MeasuredValue (0x0000) | 2070 (20.70 °C) |
| Matter subscription responses | Six successful status responses at the same timestamp |
| Alexa spoken reading | 20.4 °C (reported by tester) |

The outbound Matter reports were decoded from the Homebridge debug log; the small change was transmitted and acknowledged by the subscribed Matter peers. This rules out a 0.5 °C suppression threshold in the diagnostic plugin or Homebridge's outgoing Matter reporting for that test. The evidence strongly suggests a downstream Alexa state-processing, update-filtering or caching issue, but does not identify Amazon's precise implementation or establish that every installation is affected. Amazon has not confirmed the cause or supplied a fix.

- Open Local Alexa Relay settings and select **Refresh health** to compare the direct source value, the value sent to Matter and the local Matter readback.
- Exact temperature reporting remains the default. In v0.4.6, the optional **Match HomeKit display (0.5 °C)** setting rounds only the published temperature, so every changed rounded reading differs by at least 0.5 °C. Live events and the default five-second temperature/humidity fallback polling are unchanged. This workaround is not an Amazon bug fix, and Alexa may still cache or filter readings.
- Do not apply artificial offsets, inject false readings or repeatedly re-pair accessories to try to bypass a downstream threshold. The optional rounding mode deliberately reports a rounded measurement (up to 0.25 °C difference from the source); do not use it where exact values are required.
- Do not rely on Alexa's displayed or spoken temperature alone for temperature-critical monitoring or automations while this issue is unresolved. Use the original sensor/source monitoring instead.

## Which devices?

- **Existing Homebridge accessories:** selected lights (on/off, dimming, colour and colour temperature), switches, outlets, fans with writable speed, temperature/humidity/light/air-quality sensors, motion, occupancy, contact, water leak, smoke and carbon monoxide sensors. Sources must expose their local HAP API and run on this host or an explicitly approved private IPv4 LAN host. Discovers the main bridge and child bridges automatically, including Homebridge Dummy switches.
- **Native Apple Home/HomeKit-only devices:** use an external [Homebridge Dummy](https://github.com/mpatfield/homebridge-dummy) switch and Apple Home automations. Select the dummy switch in Local Alexa Relay. The plugin does not import Apple Home's database directly.
- **Native Matter devices:** use the device's existing Apple Home sharing/pairing code to commission it into Alexa directly. No plugin is required.

Alexa's support for individual Matter device types and commissioning may vary by Echo model, region, firmware and account. The bridge is not Matter-certified. Sensors are read-only. Water leak sensors report dry/wet state through Matter’s LeakSensor device type; availability and Alexa routines vary by controller. Polling is not instantaneous, so keep original leak alerts active and do not rely on this experimental bridge as the sole water damage alarm. Thermostats, window coverings, cameras, security systems, locks, garage doors and media players are not supported by this release. Colour-capable lights must expose writable brightness and hue/saturation or colour temperature. Fans must expose writable on/active and rotation speed. Air-quality categories are approximate translations of the HomeKit qualitative scale. Do not use a virtual relay for safety-critical equipment.

## Before installing

1. Back up Homebridge using its UI. Homebridge must be 2.6 or later in the 2.x series, using a supported Node.js version (22.12+, 24 or 26 as allowed by Homebridge).
2. Check that you have an Alexa Matter-compatible Echo/controller. Keep Alexa and this child's Matter network on the same subnet with working local IPv6 and mDNS. ISP-provided IPv6 is not necessary. If using UniFi, start with both on the same IoT VLAN and no client isolation. Do not open WAN ports or expose any additional ports to the internet.
3. Use a separate child bridge for this plugin. Enable **Matter** for the child bridge in Homebridge UI. The relay itself does not require HomeKit/HAP; source bridges (including Homebridge Dummy) must still expose HAP. Existing plugins/bridges need not be re-paired.

## Install

Once the npm release is available, open Homebridge UI → **Plugins**, search for `homebridge-local-alexa-relay` and install it. This is the recommended installation method; updates can then be installed in the UI.

For a local test build only, copy the supplied npm tarball to the Homebridge host, then from the shell in the directory containing it:

```sh
npm install --prefix /var/lib/homebridge ./homebridge-local-alexa-relay-0.4.8.tgz
```

The manual command above is for the Homebridge Raspberry Pi APT image and should be run as the Homebridge service user in its terminal. Manual npm installs can remove packages that are not declared in the target npm dependency tree; back up first and prefer the Homebridge UI for published releases. Use the administrative install method appropriate for your Homebridge environment (in Docker, install inside the container or use the UI terminal). Restart Homebridge. Locate Local Alexa Relay in Plugins; use its settings form or add its platform configuration to the existing `platforms` array. Do not overwrite your entire config.json.

### Mirror your existing Homebridge accessories

**Security:** direct mirroring uses the same local insecure HAP interface used by Homebridge UI accessory control. Anyone who can reach a source HAP port and knows its PIN can control accessories. If you already use UI accessory control it may already be enabled. If not, only enable it if you accept this reduced isolation; never expose a HAP port to the internet or untrusted VLANs. This plugin never changes that setting itself. Direct source requests are restricted to IPv4 loopback (127.0.0.1) or explicitly approved RFC1918 private IPv4 addresses. Remote HAP requests and the PIN are sent in plaintext over HTTP: use only trusted networks, restrict the source HAP ports to the relay host, and never forward them to the internet. Approval does not authenticate mDNS advertisements; reserve IPs for your Pis and verify their identity. Enabling insecure mode affects the source server, not just this plugin. If you do not want insecure mode, do not enable direct HAP mirroring.

**Automatic setup (recommended):**

1. Open Local Alexa Relay settings in Homebridge UI. Discovery starts automatically. Open **Add devices** to list compatible, reachable HAP services on the main bridge and child bridges. Existing installations open on **Selected** by default.
2. Search by name, bridge, device type or ID; tick one or several accessories in the list. Dummy switches appear as switches and are exposed to Matter as on/off outlets.
3. Click **Add selected accessories** once to add all checked devices using their original accessory names. Use **Select all shown** to tick the current search results or **Clear selection** to untick all. Ticks stay selected while searching; a refresh drops ticks for unavailable or renamed devices. You can optionally rename a device after adding it. Already-selected services are excluded from the dropdown. The selected list lets you edit names or remove devices.
4. Use **Refresh** to scan again. Offline or missing selections are retained. Nothing is exposed just by scanning. Use the normal Homebridge **Save** button and restart the plugin bridge.

Automatic sources store the configured Homebridge bridge identifier rather than its PIN or port. The plugin reads bridge configuration locally and resolves dynamic HAP ports using local mDNS advertisements matching configured bridge IDs and local interface addresses. Fixed ports are used directly. A child bridge used by this plugin is excluded; when running on the main bridge its obsolete built-in relay names are also excluded conservatively during migration. If mDNS cannot find a dynamic child bridge, assign a fixed HAP port in Homebridge and retry. Discovery cannot import arbitrary native Apple Home accessories, Matter-only bridges, or HAP devices on unapproved hosts. Compatible services must be reachable and report valid values at scan time.

**Multi-Pi setup (v0.2.1):**

1. On the dedicated Alexa relay Pi, open **Connections** in the plugin settings and click **Refresh hosts**. The Discovered hosts dropdown lists private IPv4 addresses advertising HAP services via mDNS. Advertisements may include non-Homebridge HAP devices; approve only your own Homebridge Pis.
2. Select your main Pi or enter its private IPv4 address manually. Enter its Homebridge PIN (not the Matter code or UI password), optionally label it, and click **Approve / update host**. Repeat for other Pis. A host is not contacted until explicitly approved in the settings.
3. The next scan reads compatible services from approved advertised bridges, including children. Search by Pi name, IP, child bridge or accessory name. Tick any number of devices, add them with their original names, optionally edit names afterward, and save.
4. If multicast discovery fails (e.g. across VLANs), expand **Manual ports / bridge PINs** under the approved host and add a manual HAP port, using the port in the remote Homebridge configuration or child bridge settings, not the web UI port. Set fixed ports on the remote Pi if necessary. A per-bridge PIN override is optional; the host PIN is the default. For an existing automatic source, enter the corresponding bridge username/ID to preserve its selection if mDNS is unavailable. Refresh after adding or editing manual ports.
5. Restart the Alexa relay child bridge. Both Pis need IP connectivity to the HAP ports and the source bridges must allow insecure HAP accessory control. mDNS (UDP 5353) must reach the relay Pi for automatic discovery; explicit ports work without multicast. Keep IPs stable using DHCP reservations.

Remote requests are made only to explicitly approved numeric RFC1918 IPv4 addresses (10/8, 172.16/12, 192.168/16); no DNS, internet URLs, subnet scanning or IPv6 remote endpoints. Discovery uses a short mDNS browse, so a busy network may need another Refresh. PINs are stored in the relay Pi's Homebridge config; no credentials appear in discovery responses. Port-only manual selections use fixed host/port identity; automatic selections use host and HAP bridge identity. Duplicate IDs advertised across approved hosts are treated as ambiguous. Do not select relay switches created by this plugin on another Pi. The plugin cannot identify a device already exposed through an unrelated Matter bridge.

**Existing manual configuration (still supported):** Old source IDs, ports, PINs, selected device IDs and aliases are preserved. When adding a device from a bridge already configured manually, the picker uses that original source instead of making a duplicate. Existing manually configured source details can be edited in Homebridge's JSON config editor. Enter the fixed HAP port and actual Homebridge PIN (not Matter port or setup code) if setting up a manual source. This example uses placeholder values — replace them.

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
  ]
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

### Simpler settings (v0.4.4–0.4.5)

The settings follow the setup order: **Connections**, **Add devices**, **Selected**, **Health**, and **Advanced**. New installations open on **Connections** to use the automatically configured local Homebridge or approve other Pis, check discovery results, then click **Find accessories**; existing installations open on **Selected** with a separate search and clearly labelled original names and optional Alexa aliases. Manual port and PIN overrides are tucked away under each approved host. Open **Health** to read the current local snapshot; **Advanced** contains polling, startup and diagnostic settings. Discovery still starts in the background. Opening a tab or searching does not change configuration; use Homebridge's Save button and restart the child bridge after edits. No changes were made to runtime command routing, identity checks, sensor refresh, endpoint IDs or default values.

### Temporary command tracing (v0.4.3)

For suspected accessory mapping problems, open **Advanced** in plugin settings and enable **Diagnostic command tracing (temporary)**, save and restart the relay child bridge. Filter the Homebridge log for `Command trace`. Each command records its selected source, accessory name and alias, service ID and stable Matter UUID. The write entry shows the actual validated HAP host, port, accessory ID, characteristic ID and value; the accepted entry confirms the write returned successfully. For on/off commands the subsequent readback entry identifies the same service and its observed state (not proof of physical device action). Failed commands are logged without retrying writes. The trace never prints PINs or authentication headers. Disable tracing after testing.

This diagnostic release does not change routing, device IDs, polling, endpoint registration, or pairing. Trace logging is off by default. If a command operates the wrong heater or other appliance, disconnect the physical loads before testing.

### Match HomeKit display (v0.4.6, optional)

In **Advanced**, enable **Match HomeKit display (0.5 °C)**, save and restart the relay child bridge. This rounds only temperature measurements sent to Matter to the nearest half degree (ties toward the higher value). For example, 20.2 °C becomes 20.0 °C and 20.3 °C becomes 20.5 °C. Changes within the same rounded value do not cause repeated Matter measurement writes. It does not change humidity, source readings, switch handling, polling, endpoint identities or Alexa pairings. Health continues to show exact source readings and separately shows the published and read-back values.

This is a display-compatibility workaround for the observed Alexa update threshold, not guaranteed exact agreement with every HomeKit dashboard or Alexa version. Actual published readings can differ from the source by up to 0.25 °C. Leave the option off for exact reporting or temperature-sensitive automations. Turn it off and restart to restore unrounded reporting. No need to re-pair.

### Exact sensor readings (v0.4.2)

Selected temperature and humidity sensors are read directly using the source bridge's local HAP characteristic endpoint, including readable health flags. The inventory still validates selected accessory identity. By default the direct reading is used without offsets, averaging or display rounding; Matter represents values as integers in hundredths of a degree / percent (e.g. 20.25 °C = 2025). Only values finer than Matter's native resolution require nearest-hundredth encoding.

**Refresh health** shows the last raw source value, the original inventory value, the read method, the value submitted to Matter, and (where Homebridge provides the API) the local Matter endpoint readback. A confirmed mismatch retries state publication on the next validated scan without physical-device commands. These are local diagnostics, not a reading from the Alexa app. If the source and published value agree but Alexa differs, the controller may be displaying an older or differently formatted reading. Failed direct reads retain the last valid value and mark the sensor unavailable; sources explicitly not supporting direct reads use labelled inventory fallback and retry direct reads after a cooldown. Direct sensor reads have a separate two-second deadline and are not added to the switch command path. Existing settings and endpoint IDs are retained.

### Faster settings and sensor freshness (v0.4.1)

- Settings open after reading the plugin configuration, without waiting for the live network scan. A recent local discovery preview is displayed during the scan when available; cached results are read-only and cannot be selected until a successful live scan validates them. Discovery remains local, and the preview contains no PINs. Newly approved hosts trigger a new scan rather than accepting stale results.
- Manually configured local source ports begin polling without waiting for automatic bridge discovery. Automatically discovered routes retain the existing mDNS safety checks and request deadlines. This release intentionally does not bypass cold-start discovery or shorten HAP timeouts.
- Selected temperature/humidity sensors now have a separate fallback refresh interval (default **5 seconds**, configurable 5–120 seconds). The effective interval for sources with these sensors is the faster of the general and sensor intervals; other sources keep the general interval. Intermediate sensor polls reuse only a still-valid previously verified route, re-read the complete HAP inventory, and do not extend the route lifetime. Normal scans still resolve bridge identities. No new overlapping reads or writes are queued if the previous source poll is unfinished.
- Live temperature and humidity events still trigger immediate refresh; normal polling is a fallback. Explicit reported sensor faults/inactive status or invalid readings make the service unavailable without inventing a zero value. A subsequent valid reading restores that same Matter endpoint. The health dashboard shows the last observed temperature or humidity and its readback age; the hardware's own measurement time or internal update rate is not available from this HAP interface.
- The Alexa relay child bridge itself remains Matter-only capable; **HomeKit/HAP can stay disabled on this relay**. Keep the local HAP accessory-control API enabled on the source bridges that host your selected dummy switches and sensors.

### Reliability and local connection health (v0.4.0)

- Independent source polling: a delayed bridge does not hold up the periodic refresh of other sources. Each source retains a serial queue to avoid conflicting commands.
- Failed source refreshes trigger a recovery check with bounded exponential delay (2, 4, 8, 16, up to 30 seconds), in addition to normal polling. Recovery uses the existing approved-host and identity checks. Live event subscriptions are re-established when the bridge recovers.
- A watchdog detects a source whose last completed refresh is stale (45 seconds, or the configured poll interval plus 30 seconds if greater). It logs the condition and schedules recovery when no source poll/recovery is already queued. It does not kill a running operation, replay commands or restart Homebridge automatically.
- A successful switch command returns as soon as the HAP write is acknowledged. A coalesced background refresh checks the latest requested switch state. The dashboard distinguishes accepted commands, failed commands, observed readbacks, unobserved readbacks and superseded requests. Momentary dummy switches or other controllers may change the state before readback; an unobserved value is diagnostic, not proof that the original command failed. No command is automatically repeated after a write failure or readback mismatch.
- Open plugin settings and click **Refresh health** for bridge state, selected/available devices, event versus polling status, last scan/command time, verification counts and recovery counts. The snapshot updates every five seconds locally in the Homebridge storage directory (`local-alexa-relay-health.json`); no credentials or external service are used. Counters reset on plugin restart. Stopped or outdated snapshots are marked stale. Health monitoring does not add a virtual HomeKit or Matter accessory.

The dashboard verifies relay-side communication and the HAP switch state, not the physical lamp or an Apple Home automation's success. The fast-command route cache remains unchanged. Automated simulator tests exercise 2,000 alternating switch commands, source recovery, stalled-source isolation and readback behavior. Actual Echo/Alexa and Apple Home hub reliability still requires real-world testing.

### Faster dummy-switch and light commands (v0.3.1)

Previously, forwarding a command to an automatically discovered bridge could run a new 2.2-second mDNS browse first. Now the relay reuses the most recently verified, approved host/port/PIN route for up to 30 seconds; ordinary polling refreshes it. Every command still checks the current HAP inventory, selected accessory name, device type and identity before writing. If the cached route fails during the read, the relay resolves again and may try a different verified route. Failed writes are never automatically repeated. No extra setup is required, and no existing endpoint IDs or selection settings change.

For lights controlled through Homebridge Dummy plus an Apple Home automation, there is still an additional Apple Home hub/automation hop. Compare the time from Alexa's command to the dummy switch changing and then to the physical light changing. If the dummy changes promptly but the lamp lags, check the Apple Home automation and hub rather than reducing the relay's poll interval. Direct Matter pairing or selecting the real controllable HAP light (where available) avoids the additional automation hop. Do not remove currently paired dummy switches to test this.

The optional integrated Temperature Tiles experiment from v0.3.0 has been removed. The standalone Temperature Tile plugin remains independent; this change does not modify its settings or pairings. Actual selected temperature/humidity sensors remain supported by the relay. Existing integrated tile configuration is ignored at runtime and removed from the plugin's settings when you open settings and save; other settings are retained. The old integrated history file is not deleted automatically. Previously created integrated tiles are removed from this relay's HAP bridge on restart.

### Homebridge Dummy (recommended for Apple Home automations)

The optional built-in Apple Home automation relay feature has been removed in v0.3.2. Use [Homebridge Dummy](https://github.com/mpatfield/homebridge-dummy) instead. Existing externally created dummy switches remain discoverable as normal HAP switches; existing selected dummy endpoints retain their IDs and aliases. Create your Apple Home automations using the Dummy plugin, then select those dummy switches in Local Alexa Relay. The relay's v0.3.1 fast-command path is unchanged.

**Migration:** if you used the old built-in relays, first back up your Homebridge configuration and move any dependent Apple Home automations to external dummy switches. On startup, previously created built-in relay Matter endpoints (and obsolete HAP accessories when HAP is enabled) are unregistered from this plugin; the separate Homebridge Dummy plugin and its settings are never modified. The old `relays` and `tiles` configuration keys are ignored and removed on saving this plugin's settings. Native relay endpoint IDs cannot be carried across to a newly selected external dummy. No change is required if you already use external Dummy switches.

### Pair Alexa

From Homebridge UI, open the plugin child bridge's Matter pairing section. In Alexa, add a Matter device using the Matter QR code or setup code from Homebridge. Use the controller's supported commissioning workflow. If the same Matter bridge has already been paired to another controller, open a new Matter commissioning window / sharing code. Do not scan the HomeKit code into Alexa. Allow time for Alexa to discover the bridged endpoints; some may appear as plugs/lights or not be exposed by Alexa. Test a single endpoint before adding more.

## Troubleshooting & rollback

- No source devices: verify HAP port, PIN, IPv4 listener, UI accessory control, Homebridge logs and approved host IP. If on a separate Pi, check firewall reachability and mDNS, or add its fixed manual HAP port. This is deliberately not a general-purpose network scanner.
- No Alexa devices: check Matter is enabled on the plugin child bridge, its QR code is correct, the Echo is compatible, IPv6 and mDNS work on the IoT VLAN and there is no AP client isolation. Uncertified bridges may be rejected by Alexa.
- Devices are duplicated: do not pair another plugin's existing Matter endpoint and its local mirror to the same Alexa account. Delete the duplicate from Alexa, then remove it from this plugin's device selection.
- A device changes identity/capability after a Homebridge reset: remove its selection, restart the plugin bridge, inspect the new discovery list, and add it again. Alexa may assign it a new endpoint and routines may need to be rebuilt.
- Removing an accessory selection removes only this plugin's endpoint the next time it starts. Source device and Apple Home pairings are untouched. External dummy switches and their Apple Home automations remain untouched.
- To roll back: delete the **Local Alexa Relay** child bridge from Alexa (and Apple Home if you paired its obsolete built-in switches), remove the platform block from config, uninstall with `sudo npm uninstall -g homebridge-local-alexa-relay` and restart Homebridge. Restore previous UI accessory-control setting if you changed it solely for this plugin.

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
- Existing Apple Home automation relays and manual source configuration were unchanged in that historical release.
- Local-only discovery, no cloud service or Alexa skill.

## Development

```sh
npm test
npm run check
npm pack
```

This project is experimental, not certified by Apple, Amazon or the CSA. Automated tests use a local HAP simulator, simulated mDNS responses and Matter API doubles. Tests cover legacy behavior, child bridge discovery, selection, duplicates, dummy switches and port changes. A separate v0.1.0 Homebridge 2.6.0 integration test confirmed real HAP light reads/writes, registration of all seven supported Matter service types plus a virtual relay, and persistence of relay state across restart. The test environment required a loopback-only interface shim and could not perform LAN multicast commissioning. Live LAN mDNS, the Homebridge UI host integration, actual Echo/Alexa commissioning and Apple Home automation commissioning for v0.2.1 have not been tested; LAN routing tests use mocked discovery and a loopback HAP simulator. Test on a real Homebridge installation before merging the development branch. No warranty. Never connect a safety-critical appliance to an automation relay.

References: [Homebridge Matter documentation](https://developers.homebridge.io/homebridge/), [Homebridge UI accessory control](https://github.com/homebridge/homebridge-config-ui-x/wiki/Enabling-Accessory-Control), [Homebridge pairing](https://github.com/homebridge/homebridge/wiki/Connecting-Homebridge-To-HomeKit).

## Publishing (maintainers only)

This repository includes a manually triggered, token-free npm Trusted Publishing workflow at `.github/workflows/publish.yml`. Pull requests and pushes to main run tests but do not publish automatically. The initial package release must be published by the npm account owner before configuring the trusted publisher. In npm package settings, authorize GitHub owner `knobby888`, repository `homebridge-local-alexa-relay`, workflow filename `publish.yml`, with permission to publish. The environment field is not required. Subsequent releases require a new version, passing tests, the main branch and an explicit **publish** workflow dispatch. No npm token is stored in GitHub.
