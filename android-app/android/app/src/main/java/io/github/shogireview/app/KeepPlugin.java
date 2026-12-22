package io.github.shogireview.app;

import android.util.AtomicFile;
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

// 同期先と鍵の控えを、WebView の保存領域（IndexedDB）の外に置く。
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
}
