#!/bin/bash
# Builds ClearPage signed with the "Apple Development" certificate in your keychain
# and installs it to /Applications. A signed build shows up in Safari's Extensions
# list without "Allow Unsigned Extensions" and survives Safari restarts.
# Quit and reopen Safari afterwards so it loads the new version.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

node scripts/check-rules.mjs

TEAM=$(security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject | sed -E 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/')
[ ${#TEAM} -eq 10 ] || { echo "No Apple Development certificate found. Sign in to Xcode with your Apple ID first."; exit 1; }

xcodebuild -project ClearPage/ClearPage.xcodeproj -scheme ClearPage -configuration Debug \
  -derivedDataPath build CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$TEAM" \
  CODE_SIGN_IDENTITY="Apple Development" -allowProvisioningUpdates build | grep -E ' error|BUILD' || true

APP="build/Build/Products/Debug/ClearPage.app"
RES="$APP/Contents/PlugIns/ClearPage Extension.appex/Contents/Resources"

# Every file the manifest mentions must be inside the built extension.
node -e '
const fs=require("fs"),path=require("path");const res=process.argv[1];
const m=JSON.parse(fs.readFileSync(path.join(res,"manifest.json")));
const files=new Set([m.background?.service_worker,m.action?.default_popup,...Object.values(m.icons||{}),...Object.values(m.action?.default_icon||{}),
  ...["center","look-left","look-right-soft","look-right","closed"].flatMap(n=>[32,48,96].map(z=>`icons/frames/${n}-${z}.png`)),
  ...(m.content_scripts||[]).flatMap(c=>[...(c.js||[]),...(c.css||[])]),
  ...(m.web_accessible_resources||[]).flatMap(w=>w.resources),
  ...(m.declarative_net_request?.rule_resources||[]).map(r=>r.path),"popup.js","cosmetic-data.js","popup-data.js","scriptlet-data.js","page-guard.js"].filter(Boolean));
const missing=[...files].filter(f=>!fs.existsSync(path.join(res,f)));
if(missing.length){console.error("MISSING from built extension: "+missing.join(", ")+"\nRe-run safari-web-extension-converter so Xcode bundles new files.");process.exit(1)}
console.log("bundle OK: "+files.size+" files, version "+m.version);' "$RES"

pkill -x ClearPage || true
rm -rf /Applications/ClearPage.app
cp -R "$APP" /Applications/
rm -rf "$APP"   # avoid a duplicate entry in Safari
codesign --verify --deep --strict /Applications/ClearPage.app
# Register the extension with Safari without opening the app window.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/ClearPage.app
pluginkit -a "/Applications/ClearPage.app/Contents/PlugIns/ClearPage Extension.appex"
echo "Installed. Reload open tabs (or restart Safari) to use the new version."
