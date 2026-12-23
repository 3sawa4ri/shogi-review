package io.github.shogireview.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

// アプリ内の更新（設定の「更新を確かめる」→「更新する」）。
// GitHub のリリース「android-app」の APK を取ってきて、Android のインストール画面を開く（「更新」を押すのは利用者）。
// 同じ鍵で署名した APK なので上書きになり、データは残る。
// 画面側からは Capacitor.nativePromise('Updater', 'install', { url, size }) と 'progress' で呼ぶ。
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    // 取ってきてよいのはこのリポジトリのリリースだけ
    private static final String ALLOWED = "https://github.com/3sawa4ri/shogi-review/releases/download/";
    // 推定選択率のモデル（nyoki-mtl/shogi-human-policy v0.1.1、約59MB）。設定で「取り込む」を押したときだけ取ってくる
    private static final String MODEL_URL = "https://github.com/nyoki-mtl/shogi-human-policy/releases/download/v0.1.1/policy.safetensors";
    private static final long MODEL_SIZE = 58922020L;
    private volatile int pct = 0;

    // ダウンロードの進み具合（%）
    @PluginMethod
    public void progress(PluginCall call) {
        JSObject r = new JSObject();
        r.put("pct", pct);
        call.resolve(r);
    }

    // APK を取ってきてインストール画面を開く
    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        long size = call.getLong("size", 0L);
        if (url == null || !url.startsWith(ALLOWED)) {
            call.reject("取ってくる場所が正しくありません");
            return;
        }
        // 最初の1回は「この提供元のアプリを許可」が要る。設定の画面を開いて、もう一度押してもらう
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(s);
            call.reject("開いた画面で「この提供元のアプリを許可」をオンにして、戻ってからもう一度「更新する」を押してください", "PERMISSION");
            return;
        }
        pct = 0;
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "update");
                dir.mkdirs();
                File file = new File(dir, "waitzkin.apk");
                download(url, size, file);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e) {
                call.reject("ダウンロードできませんでした: " + e.getMessage(), e);
            }
        }).start();
    }

    // 推定選択率のモデルをアプリのキャッシュに取ってくる。画面側が読み込んで保存し、clearModel で消す
    @PluginMethod
    public void fetchModel(PluginCall call) {
        pct = 0;
        new Thread(() -> {
            try {
                File file = modelFile();
                file.getParentFile().mkdirs();
                download(MODEL_URL, MODEL_SIZE, file);
                JSObject r = new JSObject();
                r.put("path", file.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                call.reject("ダウンロードできませんでした: " + e.getMessage(), e);
            }
        }).start();
    }

    // 取ってきたモデルのファイルを消す
    @PluginMethod
    public void clearModel(PluginCall call) {
        modelFile().delete();
        call.resolve();
    }

    private File modelFile() {
        return new File(new File(getContext().getCacheDir(), "model"), "policy.safetensors");
    }

    // url の中身を file に書く（GitHub は別の場所へ転送するので、転送先をたどる）
    private void download(String url, long size, File file) throws Exception {
        HttpURLConnection c = null;
        for (int hop = 0; hop < 5; hop++) {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "Waitzkin");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) throw new Exception("応答 " + code);
            break;
        }
        long total = size > 0 ? size : c.getContentLengthLong();
        long got = 0;
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                got += n;
                if (total > 0) pct = (int) Math.min(100, got * 100 / total);
            }
        } finally {
            c.disconnect();
        }
        if (size > 0 && got != size) throw new Exception("途中で切れました");
    }
}
