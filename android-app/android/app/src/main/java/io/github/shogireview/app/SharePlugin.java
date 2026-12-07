package io.github.shogireview.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

// 他のアプリの「共有」から送られた画像を受け取る。
// 受け取った時点で中身を読んでおき（共有の読み取り許可は一時的なため）、画面側が take で取り出す。
// 画面側からは Capacitor.nativePromise('Share', 'take', {}) で呼ぶ。
@CapacitorPlugin(name = "Share")
public class SharePlugin extends Plugin {

    private static final String TAG = "Kyokumen";
    private static final List<JSObject> pending = new ArrayList<>();

    // 共有の Intent なら画像を読み込んでためておく。ためたら true
    static boolean receive(Context ctx, Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        String type = intent.getType();
        if (type == null || !type.startsWith("image/")) return false;
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = getStream(intent);
            if (u != null) uris.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = getStreams(intent);
            if (list != null) uris.addAll(list);
        } else {
            return false;
        }
        ContentResolver cr = ctx.getContentResolver();
        int n = 0;
        for (Uri u : uris) {
            try {
                JSObject f = new JSObject();
                f.put("name", displayName(cr, u));
                String t = cr.getType(u);
                f.put("type", t != null ? t : type);
                f.put("data", Base64.encodeToString(readAll(cr, u), Base64.NO_WRAP));
                synchronized (pending) { pending.add(f); }
                n++;
            } catch (Exception e) {
                Log.w(TAG, "共有された画像を読めませんでした", e);
            }
        }
        // 同じ Intent を二度受け取らないように消しておく
        intent.setAction(null);
        return n > 0;
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSArray arr = new JSArray();
        synchronized (pending) {
            for (JSObject f : pending) arr.put(f);
            pending.clear();
        }
        JSObject r = new JSObject();
        r.put("files", arr);
        call.resolve(r);
    }

    @SuppressWarnings("deprecation")
    private static Uri getStream(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> getStreams(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
        return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    private static String displayName(ContentResolver cr, Uri u) {
        try (Cursor c = cr.query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (Exception e) {
            // 名前が取れなくても続ける
        }
        String last = u.getLastPathSegment();
        return last != null ? last : "shared.png";
    }

    private static byte[] readAll(ContentResolver cr, Uri u) throws IOException {
        try (InputStream in = cr.openInputStream(u)) {
            if (in == null) throw new IOException("開けませんでした");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int k;
            while ((k = in.read(buf)) > 0) out.write(buf, 0, k);
            return out.toByteArray();
        }
    }
}
