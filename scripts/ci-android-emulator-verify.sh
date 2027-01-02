#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. Installing Official 2.0.0 My-Smart-Store.apk on Android 14 ==="
adb install -r apk-under-test/My-Smart-Store.apk
adb logcat -c

echo "=== 2. Launching com.mysmartstore.official/.MainActivity ==="
adb shell am start -W -n com.mysmartstore.official/.MainActivity
sleep 6

echo "=== 3. Checking App Process Alive ==="
adb shell pidof com.mysmartstore.official

echo "=== 4. Testing Protected Embedded whatsmeow Engine (127.0.0.1:18457) ==="
adb root || true
sleep 2
adb forward tcp:18457 tcp:18457
curl -sf http://127.0.0.1:18457/wa/health
echo ""

UNAUTH_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18457/wa/status)
echo "Unauthenticated /wa/status HTTP code: $UNAUTH_CODE"
if [ "$UNAUTH_CODE" != "401" ]; then
  echo "Expected 401 on unauthenticated engine request, got $UNAUTH_CODE"
  exit 1
fi

ENGINE_TOKEN=$(adb shell "cat /data/data/com.mysmartstore.official/files/waengine/engine.token" | tr -d '\r\n')
if [ -z "$ENGINE_TOKEN" ]; then
  echo "Failed to read per-run engine.token"
  exit 1
fi
curl -sf -H "Authorization: Bearer $ENGINE_TOKEN" http://127.0.0.1:18457/wa/status
echo ""

echo "=== 5. Testing Authenticated WhatsApp Handshake (/wa/connect) Inside Android 14 ==="
curl -sf -X POST \
  -H "Authorization: Bearer $ENGINE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}' \
  http://127.0.0.1:18457/wa/connect | tee /tmp/wa_connect.json
echo ""
grep -q '"qr_ready"' /tmp/wa_connect.json

echo "=== 6. Seeding Persistent User Data & Testing In-Place Upgrade with Same Key (P4-6) ==="
MARKER='{"customer":"سارة","total_sar":145.5,"verified":"persist_across_upgrade"}'
adb shell "printf '%s' '$MARKER' > /data/data/com.mysmartstore.official/files/upgrade_survival_check.json"
adb shell "test -f /data/data/com.mysmartstore.official/files/waengine/archive.db"

V1=$(adb shell dumpsys package com.mysmartstore.official | grep -m1 "versionName=" | tr -d '\r')
echo "Before upgrade: $V1"

adb install -r apk-under-test/My-Smart-Store-upgrade-test.apk
adb shell am start -W -n com.mysmartstore.official/.MainActivity
sleep 6
adb shell pidof com.mysmartstore.official
adb forward tcp:18457 tcp:18457

V2=$(adb shell dumpsys package com.mysmartstore.official | grep -m1 "versionName=" | tr -d '\r')
echo "After in-place upgrade: $V2"
echo "$V2" | grep -q "2.0.1"

AFTER_MARKER=$(adb shell "cat /data/data/com.mysmartstore.official/files/upgrade_survival_check.json" | tr -d '\r\n')
if [ "$AFTER_MARKER" != "$MARKER" ]; then
  echo "ERROR: App data did NOT survive in-place upgrade! Got: $AFTER_MARKER"
  exit 1
fi
adb shell "test -f /data/data/com.mysmartstore.official/files/waengine/archive.db"
echo "In-place upgrade preserved user data & SQLite archive intact ✓"

echo "=== 7. Clean Disconnect After Upgrade ==="
NEW_TOKEN=$(adb shell "cat /data/data/com.mysmartstore.official/files/waengine/engine.token" | tr -d '\r\n')
curl -sf -X POST \
  -H "Authorization: Bearer $NEW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"clearAuth":true}' \
  http://127.0.0.1:18457/wa/disconnect
echo ""
echo "=== ALL LIVE ANDROID 14 EMULATOR & SAME-KEY UPGRADE CHECKS PASSED! ==="
