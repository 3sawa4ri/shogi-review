package io.github.shogireview.app;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

// バックアップのファイルを「ダウンロード/局面復習帳」に保存する。
// 共有のダウンロードフォルダに置くので、アプリを消してもファイルは残る（読み込みは設定の「読み込む」から選ぶ）。
// 画面側からは Capacitor.nativePromise('Backup', 'save', { name, text, overwrite }) で呼ぶ。
@CapacitorPlugin(name = "Backup")
public class BackupPlugin extends Plugin {

    private static final String SUB = "局面復習帳";

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name");
        String text = call.getString("text");
        boolean overwrite = Boolean.TRUE.equals(call.getBoolean("overwrite", false));
        if (name == null || text == null) {
            call.reject("保存する名前と中身がありません");
            return;
        }
        try {
            String where = write(name, text.getBytes(StandardCharsets.UTF_8), overwrite);
            JSObject r = new JSObject();
            r.put("path", where);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("保存できませんでした: " + e.getMessage(), e);
        }
    }

    // ファイルに書く。overwrite なら同じ名前のファイル（このアプリが作ったもの）を上書きする
    private String write(String name, byte[] bytes, boolean overwrite) throws IOException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Android 9 以前: アプリ専用のフォルダに置く（アプリを消すと消える）
            File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), SUB);
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("フォルダを作れませんでした");
            File f = new File(dir, name);
            try (FileOutputStream os = new FileOutputStream(f, false)) {
                os.write(bytes);
            }
            return f.getAbsolutePath();
        }

        ContentResolver cr = getContext().getContentResolver();
        Uri coll = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        String rel = Environment.DIRECTORY_DOWNLOADS + "/" + SUB + "/";

        Uri uri = null;
        if (overwrite) {
            String sel = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
            try (Cursor c = cr.query(coll, new String[] { MediaStore.MediaColumns._ID }, sel, new String[] { rel, name }, null)) {
                if (c != null && c.moveToFirst()) uri = ContentUris.withAppendedId(coll, c.getLong(0));
            }
        }

        boolean created = false;
        if (uri == null) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            uri = cr.insert(coll, v);
            if (uri == null) throw new IOException("ファイルを作れませんでした");
            created = true;
        }

        try (OutputStream os = cr.openOutputStream(uri, "wt")) {
            if (os == null) throw new IOException("ファイルを開けませんでした");
            os.write(bytes);
        }

        if (created) {
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        }
        return rel + name;
    }
}
