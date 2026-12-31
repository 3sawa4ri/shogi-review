package io.github.shogireview.app;

import android.util.AtomicFile;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

// 同期先と鍵、推定選択率のモデルの控えを、WebView の保存領域（IndexedDB）の外に置く。
// WebView の保存領域は端末の空きが少ないときなどに丸ごと消えることがあり、そのとき画面側がここから戻す。
// 置き場所はアプリ専用（ほかのアプリからは読めない）で、Google のバックアップにも入らない noBackupFilesDir。
// 画面側からは Capacitor.nativePromise('Keep', 'save' / 'load' / 'clear', { text }) で呼ぶ。
@CapacitorPlugin(name = "Keep")
public class KeepPlugin extends Plugin {

    private AtomicFile file() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "sync.json"));
    }

    // 控えを書く（途中で止まっても前の控えが残る）
    @PluginMethod
    public void save(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("中身がありません");
            return;
        }
        AtomicFile f = file();
        FileOutputStream os = null;
        try {
            os = f.startWrite();
            os.write(text.getBytes(StandardCharsets.UTF_8));
            f.finishWrite(os);
            call.resolve();
        } catch (IOException e) {
            if (os != null) f.failWrite(os);
            call.reject("控えを保存できませんでした: " + e.getMessage(), e);
        }
    }

    // 控えを読む（なければ空文字）
    @PluginMethod
    public void load(PluginCall call) {
        JSObject r = new JSObject();
        try {
            r.put("text", new String(file().readFully(), StandardCharsets.UTF_8));
        } catch (FileNotFoundException e) {
            r.put("text", "");
        } catch (IOException e) {
            call.reject("控えを読めませんでした: " + e.getMessage(), e);
            return;
        }
        call.resolve(r);
    }

    // 控えを消す
    @PluginMethod
    public void clear(PluginCall call) {
        file().delete();
        call.resolve();
    }

    // ---- 推定選択率のモデルの控え（1つ約59MB。kind は base / furi） ----
    // 画面側から modelWrite で少しずつ受け取り、modelDone で確定する。情報（.json）は中身を書き終えてから置く

    private File modelFile(PluginCall call, String ext) throws IOException {
        String kind = call.getString("kind", "");
        if (!"base".equals(kind) && !"furi".equals(kind)) throw new IOException("モデルの種類が正しくありません");
        File dir = new File(getContext().getNoBackupFilesDir(), "models");
        dir.mkdirs();
        return new File(dir, kind + ext);
    }

    // 控えの情報と、中身のファイルの場所（なければ text は空）
    @PluginMethod
    public void modelMeta(PluginCall call) {
        try {
            JSObject r = new JSObject();
            File bin = modelFile(call, ".bin");
            r.put("path", bin.getAbsolutePath());
            try {
                r.put("text", bin.exists() ? new String(new AtomicFile(modelFile(call, ".json")).readFully(), StandardCharsets.UTF_8) : "");
            } catch (FileNotFoundException e) {
                r.put("text", "");
            }
            call.resolve(r);
        } catch (IOException e) {
            call.reject("控えを読めませんでした: " + e.getMessage(), e);
        }
    }

    // 中身の一部（base64）を書き足す。first なら最初から書き直す
    @PluginMethod
    public void modelWrite(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("中身がありません");
            return;
        }
        try (FileOutputStream os = new FileOutputStream(modelFile(call, ".tmp"), !Boolean.TRUE.equals(call.getBoolean("first", false)))) {
            os.write(Base64.decode(data, Base64.DEFAULT));
        } catch (IOException | IllegalArgumentException e) {
            call.reject("控えを保存できませんでした: " + e.getMessage(), e);
            return;
        }
        call.resolve();
    }

    // 書き終えた中身を控えとして確定する
    @PluginMethod
    public void modelDone(PluginCall call) {
        String text = call.getString("text");
        long size = call.getData().optLong("size", -1L); // getLong は小さい数を受け取れない
        FileOutputStream os = null;
        AtomicFile json = null;
        try {
            File tmp = modelFile(call, ".tmp");
            if (text == null || tmp.length() != size) throw new IOException("大きさが合いません");
            json = new AtomicFile(modelFile(call, ".json"));
            json.delete();
            if (!tmp.renameTo(modelFile(call, ".bin"))) throw new IOException("置き換えられません");
            os = json.startWrite();
            os.write(text.getBytes(StandardCharsets.UTF_8));
            json.finishWrite(os);
            call.resolve();
        } catch (IOException e) {
            if (os != null) json.failWrite(os);
            call.reject("控えを保存できませんでした: " + e.getMessage(), e);
        }
    }

    // モデルの控えを消す
    @PluginMethod
    public void modelClear(PluginCall call) {
        try {
            new AtomicFile(modelFile(call, ".json")).delete();
            modelFile(call, ".bin").delete();
            modelFile(call, ".tmp").delete();
            call.resolve();
        } catch (IOException e) {
            call.reject("控えを消せませんでした: " + e.getMessage(), e);
        }
    }
}
