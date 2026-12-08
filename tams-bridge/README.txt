TAMS Bridge
===========

Keeps TAMS up to date with the school's ERP. It runs on the ERP server, reads
students and classes (read-only), and sends them to TAMS over the internet.
Nothing on the school network is opened up: the bridge only makes outgoing calls.

It syncs every day at noon. Admins can also press "Sync now" on the TAMS
Students page; the bridge picks that up within 2 minutes.


INSTALL (on the ERP server, about 5 minutes)
-------
Before you start: Node.js LTS must be installed (https://nodejs.org).

1. Copy this folder to C:\TAMS\bridge

2. Right-click setup-erp-login.cmd > Run as administrator.
   Enter the ERP database name (e.g. dbkaiboidb) when asked.
   This creates the read-only login and saves its details in config.env.

3. Open config.env in Notepad and fill in:
     TAMS_URL=   this school's TAMS address, e.g. https://kaiboi-tams.vercel.app
     BRIDGE_KEY= the same value as ERP_BRIDGE_KEY in this school's Vercel settings

4. Right-click install.cmd > Run as administrator.
   It tests both connections and prints OK or FAIL for each.
   When everything is OK, the bridge is scheduled and running.


USEFUL COMMANDS (from this folder)
---------------
  node bridge.js check    test the ERP and TAMS connections
  node bridge.js sync     sync right now
  logs\bridge.log         what the bridge has done, newest at the bottom

To remove it: right-click uninstall.cmd > Run as administrator.
