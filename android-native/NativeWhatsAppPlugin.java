package com.mysmartstore.official;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativeWhatsApp")
public class NativeWhatsAppPlugin extends Plugin {

    @PluginMethod
    public void ensureEngineRunning(PluginCall call) {
        Context ctx = getContext();
        String token = WhatsAppForegroundService.getOrInitToken(ctx);
        try {
            Intent svc = new Intent(ctx, WhatsAppForegroundService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(svc);
            } else {
                ctx.startService(svc);
            }
        } catch (Throwable ignored) {
        }

        long deadline = System.currentTimeMillis() + 4500;
        while (!WhatsAppForegroundService.engineStarted
                && WhatsAppForegroundService.engineError.isEmpty()
                && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(120);
            } catch (InterruptedException ignored) {
                break;
            }
        }

        JSObject ret = new JSObject();
        ret.put("engineUrl", "http://127.0.0.1:" + WhatsAppForegroundService.ENGINE_PORT);
        ret.put("engineToken", token);
        ret.put("ready", WhatsAppForegroundService.engineStarted);
        ret.put("error", WhatsAppForegroundService.engineError);
        call.resolve(ret);
    }

    @PluginMethod
    public void checkBatteryOptimization(PluginCall call) {
        boolean ignoring = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Context ctx = getContext();
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ignoring = pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                }
            } catch (Throwable ignored) {
            }
        }
        call.resolve(new JSObject().put("ignoring", ignoring));
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimization(PluginCall call) {
        boolean opened = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Context ctx = getContext();
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (Throwable firstErr) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                    opened = true;
                } catch (Throwable ignored) {
                }
            }
        }
        call.resolve(new JSObject().put("opened", opened));
    }

    @PluginMethod
    public void openWhatsAppApp(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        Intent launch = pm.getLaunchIntentForPackage("com.whatsapp.w4b");
        if (launch == null) {
            launch = pm.getLaunchIntentForPackage("com.whatsapp");
        }
        if (launch != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(launch);
            call.resolve(new JSObject().put("opened", true));
        } else {
            call.resolve(new JSObject().put("opened", false));
        }
    }
}
