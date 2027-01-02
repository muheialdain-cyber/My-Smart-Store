package com.mysmartstore.official;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

import waengine.Waengine;

public class WhatsAppForegroundService extends Service {
    private static final String TAG = "MySmartStoreEngine";
    private static final String CHANNEL_ENGINE_ID = "mysmartstore_wa_engine_v2";
    private static final String CHANNEL_MSG_ID = "mysmartstore_wa_messages_v2";
    private static final int NOTIF_ID = 4794;
    public static final int ENGINE_PORT = 18457;

    private static final Object TOKEN_LOCK = new Object();
    private static volatile String engineToken = "";

    public static volatile boolean engineStarted = false;
    public static volatile String engineError = "";

    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private volatile boolean serviceAlive = false;
    private volatile String lastStatusText = "";
    private volatile long lastNotifiedSeq = -1;
    private Thread monitorThread;

    public static String getOrInitToken(Context context) {
        synchronized (TOKEN_LOCK) {
            if (engineToken != null && !engineToken.isEmpty()) {
                return engineToken;
            }
            byte[] rnd = new byte[32];
            new SecureRandom().nextBytes(rnd);
            StringBuilder sb = new StringBuilder(64);
            for (byte b : rnd) {
                sb.append(String.format("%02x", b & 0xff));
            }
            engineToken = sb.toString();
            if (context != null) {
                try {
                    File dataDir = new File(context.getFilesDir(), "waengine");
                    if (!dataDir.exists()) dataDir.mkdirs();
                    File tokenFile = new File(dataDir, "engine.token");
                    try (FileOutputStream fos = new FileOutputStream(tokenFile, false)) {
                        fos.write(engineToken.getBytes(StandardCharsets.UTF_8));
                    }
                    tokenFile.setReadable(false, false);
                    tokenFile.setReadable(true, true);
                    tokenFile.setWritable(false, false);
                    tokenFile.setWritable(true, true);
                } catch (Throwable t) {
                    Log.w(TAG, "Unable to persist engine.token: " + t.getMessage());
                }
            }
            return engineToken;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        serviceAlive = true;
        getOrInitToken(this);
        createNotificationChannels();
        startForegroundSafe("جاري تهيئة اتصال واتساب...");
        startEngineAsync();
        registerNetworkCallbackSafe();
        startStatusAndMessageMonitor();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        serviceAlive = true;
        getOrInitToken(this);
        if (lastStatusText.isEmpty()) {
            startForegroundSafe("محرك واتساب نشط في الخلفية");
        }
        startEngineAsync();
        return START_STICKY;
    }

    // Android 14 (API 34) & Android 15 (API 35) foreground service timeout safeguard
    public void onTimeout(int startId, int fgsType) {
        Log.w(TAG, "Foreground service timeout triggered (fgsType=" + fgsType + "), stopping foreground cleanly");
        handleTimeoutCleanup(startId);
    }

    public void onTimeout(int startId) {
        Log.w(TAG, "Foreground service timeout triggered, stopping foreground cleanly");
        handleTimeoutCleanup(startId);
    }

    private void handleTimeoutCleanup(int startId) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
            stopSelf(startId);
        } catch (Throwable ignored) {
        }
    }

    private Notification buildEngineNotification(String shortStatusAr) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ENGINE_ID)
                .setContentTitle("متجري الذكي")
                .setContentText(shortStatusAr)
                .setSmallIcon(getApplicationInfo().icon)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pendingIntent)
                .build();
    }

    private void startForegroundSafe(String statusText) {
        try {
            lastStatusText = statusText;
            Notification notification = buildEngineNotification(statusText);
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            } else {
                startForeground(NOTIF_ID, notification);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Foreground notification fallback: " + t.getMessage());
            try {
                startForeground(NOTIF_ID, buildEngineNotification(statusText));
            } catch (Throwable ignored) {
            }
        }
    }

    private void updateEngineNotificationIfChanged(String nextStatusText) {
        if (nextStatusText == null || nextStatusText.isEmpty() || nextStatusText.equals(lastStatusText)) {
            return;
        }
        lastStatusText = nextStatusText;
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.notify(NOTIF_ID, buildEngineNotification(nextStatusText));
            }
        } catch (Throwable ignored) {
        }
    }

    private void postIncomingMessageNotification(String senderName, String previewBody, int seqId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm == null) return;
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pendingIntent = PendingIntent.getActivity(this, 100 + (seqId % 500), openIntent, piFlags);

            String title = (senderName == null || senderName.trim().isEmpty())
                    ? "رسالة واتساب جديدة"
                    : "رسالة من " + senderName.trim();
            String body = (previewBody == null || previewBody.trim().isEmpty())
                    ? "وصلت رسالة أو صورة طلب جديدة"
                    : previewBody.trim();
            if (body.length() > 110) body = body.substring(0, 110) + "…";

            Notification alert = new NotificationCompat.Builder(this, CHANNEL_MSG_ID)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setSmallIcon(getApplicationInfo().icon)
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                    .setContentIntent(pendingIntent)
                    .build();
            nm.notify(9000 + (seqId % 500), alert);
        }
    }

    private void startEngineAsync() {
        if (engineStarted) return;
        final String token = getOrInitToken(this);
        new Thread(() -> {
            synchronized (WhatsAppForegroundService.class) {
                if (engineStarted) return;
                try {
                    File dataDir = new File(getFilesDir(), "waengine");
                    if (!dataDir.exists()) dataDir.mkdirs();
                    String err = Waengine.startServer(dataDir.getAbsolutePath(), ENGINE_PORT, token);
                    if (err != null && !err.isEmpty()) {
                        engineError = err;
                        Log.e(TAG, "Engine start failed: " + err);
                        updateEngineNotificationIfChanged("تعذر تشغيل محرك واتساب");
                    } else {
                        engineStarted = true;
                        engineError = "";
                        Log.i(TAG, "Native whatsmeow engine running on 127.0.0.1:" + ENGINE_PORT);
                    }
                } catch (Throwable t) {
                    engineError = t.getMessage() != null ? t.getMessage() : t.toString();
                    Log.e(TAG, "Engine exception", t);
                }
            }
        }, "waengine-starter").start();
    }

    private void registerNetworkCallbackSafe() {
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            NetworkRequest req = new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build();
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    if (!engineStarted) return;
                    new Thread(() -> {
                        try {
                            requestLocalEngine("POST", "/wa/reconnect", "{}");
                        } catch (Throwable ignored) {
                        }
                    }, "waengine-net-reconnect").start();
                }
            };
            connectivityManager.registerNetworkCallback(req, networkCallback);
        } catch (Throwable t) {
            Log.w(TAG, "NetworkCallback registration skipped: " + t.getMessage());
        }
    }

    private void startStatusAndMessageMonitor() {
        if (monitorThread != null && monitorThread.isAlive()) return;
        monitorThread = new Thread(() -> {
            while (serviceAlive) {
                try {
                    Thread.sleep(6000);
                    if (!serviceAlive || !engineStarted) continue;

                    String statusJson = requestLocalEngine("GET", "/wa/status", null);
                    if (statusJson != null && !statusJson.isEmpty()) {
                        JSONObject st = new JSONObject(statusJson);
                        String rawStatus = st.optString("status", "disconnected");
                        String label = mapArabicNotificationStatus(rawStatus, st.optBoolean("hasSession", false));
                        updateEngineNotificationIfChanged(label);
                    }

                    if (lastNotifiedSeq < 0) {
                        String initInbox = requestLocalEngine("GET", "/wa/inbox?since=999999999&limit=1", null);
                        if (initInbox != null && !initInbox.isEmpty()) {
                            JSONObject ib = new JSONObject(initInbox);
                            lastNotifiedSeq = ib.optLong("maxSeq", 0);
                        }
                    } else {
                        String inboxJson = requestLocalEngine("GET", "/wa/inbox?since=" + lastNotifiedSeq + "&limit=20", null);
                        if (inboxJson != null && !inboxJson.isEmpty()) {
                            JSONObject ib = new JSONObject(inboxJson);
                            JSONArray msgs = ib.optJSONArray("messages");
                            if (msgs != null) {
                                for (int i = 0; i < msgs.length(); i++) {
                                    JSONObject m = msgs.optJSONObject(i);
                                    if (m == null) continue;
                                    long seq = m.optLong("seq", 0);
                                    if (seq > lastNotifiedSeq) lastNotifiedSeq = seq;
                                    String evType = m.optString("eventType", "message");
                                    String dir = m.optString("direction", "in");
                                    boolean isHist = m.optBoolean("isHistory", false);
                                    if ("message".equals(evType) && "in".equals(dir) && !isHist) {
                                        postIncomingMessageNotification(
                                                m.optString("name", m.optString("phone", "")),
                                                m.optString("body", ""),
                                                (int) seq
                                        );
                                    }
                                }
                            }
                        }
                    }
                } catch (InterruptedException ie) {
                    break;
                } catch (Throwable ignored) {
                }
            }
        }, "waengine-status-monitor");
        monitorThread.setDaemon(true);
        monitorThread.start();
    }

    private String mapArabicNotificationStatus(String status, boolean hasSession) {
        if ("connected".equals(status)) return "واتساب متصل ويعمل";
        if ("reconnecting".equals(status)) return "يعيد الاتصال بواتساب...";
        if ("connecting".equals(status)) return "جاري الاتصال بواتساب...";
        if ("pairing_code_ready".equals(status)) return "كود الربط جاهز للإدخال";
        if ("qr_ready".equals(status)) return "بانتظار مسح رمز الربط";
        if ("needs_relink".equals(status)) return "يحتاج ربطاً جديداً بواتساب";
        if ("banned_temp".equals(status)) return "حظر مؤقت من واتساب";
        if ("outdated".equals(status)) return "التطبيق يحتاج تحديثاً للربط";
        return hasSession ? "غير متصل (جلسة محفوظة)" : "غير متصل بواتساب";
    }

    private String requestLocalEngine(String method, String path, String jsonBody) throws Exception {
        String token = getOrInitToken(this);
        URL url = new URL("http://127.0.0.1:" + ENGINE_PORT + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(2500);
        conn.setReadTimeout(3500);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Authorization", "Bearer " + token);
        if (jsonBody != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            byte[] payload = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }
        }
        int code = conn.getResponseCode();
        InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
        } finally {
            conn.disconnect();
        }
        return sb.toString();
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) return;

            NotificationChannel engineChannel = new NotificationChannel(
                    CHANNEL_ENGINE_ID,
                    "حالة اتصال واتساب",
                    NotificationManager.IMPORTANCE_LOW
            );
            engineChannel.setDescription("يعرض حالة اتصال متجري الذكي بواتساب في الخلفية بهدوء");
            engineChannel.setShowBadge(false);
            manager.createNotificationChannel(engineChannel);

            NotificationChannel msgChannel = new NotificationChannel(
                    CHANNEL_MSG_ID,
                    "رسائل وطلبات الزبونات",
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            msgChannel.setDescription("تنبيهات وصول رسائل أو صور طلبات جديدة من الزبونات");
            msgChannel.setShowBadge(true);
            manager.createNotificationChannel(msgChannel);
        }
    }

    @Override
    public void onDestroy() {
        serviceAlive = false;
        if (monitorThread != null) {
            monitorThread.interrupt();
        }
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Throwable ignored) {
            }
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
