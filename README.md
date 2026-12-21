# Local Alexa Relay for Homebridge

Experimental **v0.1.0**, for Homebridge **2.6.x (or compatible 2.x newer versions)**. No extra cloud service, Alexa skill, account, API key, subscription, or runtime dependencies. Alexa itself still uses Amazon's services for voice processing and may require internet for setup. Device commands from the Matter bridge are routed locally.

## Which devices?

- **Existing Homebridge accessories:** selected lights (on/off or dimming), switches, outlets, temperature/humidity sensors, motion and contact sensors. Sources must be running on the same host as this plugin and expose their local HAP API. Supports the main bridge and explicitly configured child bridges.
- **Native Apple Home/HomeKit-only devices:** use an optional virtual on/off switch and Apple Home automations. No re-pairing or device reset. This does not import Apple Home's database; a virtual relay is not a direct connection to the accessory.
- **Native Matter devices:** use the device's existing Apple Home sharing/pairing code to commission it into Alexa directly. No plugin is required.

Alexa's support for individual Matter device types and commissioning may vary by Echo model, region, firmware and account. The bridge is not Matter-certified. Sensors are read-only. Colour, thermostats, cameras, security systems, locks, garage doors and media players are not supported by this release. Do not use a virtual relay for safety-critical equipment.

## Before installing

1. Back up Homebridge using its UI. Homebridge must be 2.6 or later in the 2.x series, using a supported Node.js version (22.12+, 24 or 26 as allowed by Homebridge).
2. Check that you have an Alexa Matter-compatible Echo/controller. Keep Alexa and this child's Matter network on the same subnet with working local IPv6 and mDNS. ISP-provided IPv6 is not necessary. If using UniFi, start with both on the same IoT VLAN and no client isolation. Do not open WAN ports or expose any additional ports to the internet.
3. Use a separate child bridge for this plugin. Enable **Matter** for the child bridge in Homebridge UI. Enable **HomeKit/HAP** as well if you want automation relays. Existing plugins/bridges need not be re-paired.

## Install

Copy the supplied npm tarball to the Homebridge host, then from the shell in the directory containing it:

```sh
sudo npm install -g ./homebridge-local-alexa-relay-0.1.0.tgz
```

Use the administrative install method appropriate for your Homebridge environment (in Docker, install inside the container or use the UI terminal). Restart Homebridge. Locate Local Alexa Relay in Plugins; use its settings form or add its platform configuration to the existing `platforms` array. Do not overwrite your entire config.json.

### Option A — mirror your existing Homebridge accessories

**Security:** direct mirroring uses the same local insecure HAP interface used by Homebridge UI accessory control. Anyone who can reach a source HAP port and knows its PIN can control accessories. If you already use UI accessory control it may already be enabled. If not, only enable it if you accept this reduced isolation; never expose a HAP port to the internet or untrusted VLANs. This plugin never changes that setting itself. Direct source requests are restricted to IPv4 loopback (127.0.0.1), but enabling insecure mode affects the source server, not just this plugin. If you don't want insecure mode, use Option B.

Add a source per Homebridge/HAP child bridge. Enter its fixed HAP port and actual Homebridge PIN (not Matter port or setup code). If a child bridge is assigned a dynamic HAP port, set a fixed unused port using that child's bridge config and restart. This example uses a placeholder port and PIN — replace them.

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

The plugin polls the local accessory inventory (default every 10 seconds), synchronizes real state to Matter, and revalidates device identity before every write. It does not perform cloud discovery or change any source pairing. Source timeouts retain existing Matter endpoint IDs; source recovery needs no re-pair. HAP write errors are returned to the Matter controller rather than treated as success. Very large bridges may benefit from a longer polling interval (up to 120 seconds).

### Option B — native Apple Home-only accessories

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

- No source devices: verify the HAP port, PIN, loopback IPv4 listener, UI accessory control setting, and Homebridge logs. The sources must run on the same host/network namespace. This is deliberately not a general-purpose network scanner.
- No Alexa devices: check Matter is enabled on the plugin child bridge, its QR code is correct, the Echo is compatible, IPv6 and mDNS work on the IoT VLAN and there is no AP client isolation. Uncertified bridges may be rejected by Alexa.
- Devices are duplicated: do not pair another plugin's existing Matter endpoint and its local mirror to the same Alexa account. Delete the duplicate from Alexa, then remove it from this plugin's device selection.
- A device changes identity/capability after a Homebridge reset: remove its selection, restart the plugin bridge, inspect the new discovery list, and add it again. Alexa may assign it a new endpoint and routines may need to be rebuilt.
- Removing a relay/device selection removes only this plugin's endpoint the next time it starts. Source device and Apple Home pairings are untouched. Remove automations referencing the virtual switch.
- To roll back: delete the **Local Alexa Relay** child bridge from Alexa (and Apple Home if you paired its relay switches), remove the platform block from config, uninstall with `sudo npm uninstall -g homebridge-local-alexa-relay` and restart Homebridge. Restore previous UI accessory-control setting if you changed it solely for this plugin.

## Development

```sh
npm test
npm run check
npm pack
```

This project is experimental, not certified by Apple, Amazon or the CSA. Automated tests use a local HAP simulator and Matter API doubles (7 tests passed). A separate Homebridge 2.6.0 integration test confirmed real HAP light reads/writes, registration of all seven supported Matter service types plus a virtual relay, and persistence of relay state across restart. The test environment required a loopback-only interface shim and could not perform LAN multicast commissioning. Actual Echo/Alexa and Apple Home automation commissioning have not been tested. No warranty. Never connect a safety-critical appliance to an automation relay.

References: [Homebridge Matter documentation](https://developers.homebridge.io/homebridge/), [Homebridge UI accessory control](https://github.com/homebridge/homebridge-config-ui-x/wiki/Enabling-Accessory-Control), [Homebridge pairing](https://github.com/homebridge/homebridge/wiki/Connecting-Homebridge-To-HomeKit).
