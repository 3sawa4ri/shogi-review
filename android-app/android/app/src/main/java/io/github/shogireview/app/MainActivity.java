package io.github.shogireview.app;

import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.webkit.Profile;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

// 局面復習帳の Android 版。中身は Web 版と同じ HTML/JS を、アプリの中の WebView で動かす。
// データ（IndexedDB）はアプリ専用の領域に入るので、Chrome の閲覧データ削除の影響を受けない。
//
// エンジン（WebAssembly のスレッド）には SharedArrayBuffer が必要。
// WebView では次の2つがそろったときだけ使える（WebView 153 以降、androidx.webkit 1.18 以降）:
//   1. アプリが自分の配信元（https://localhost）を「分離してよい」一覧に載せる
//   2. ページに Document-Isolation-Policy ヘッダーを付ける
public class MainActivity extends BridgeActivity {

    private static final String TAG = "Kyokumen";
    private static final String ORIGIN = "https://localhost";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BackupPlugin.class); // バックアップのファイルをダウンロードフォルダに保存する
        registerPlugin(SharePlugin.class); // 他のアプリから共有された画像を受け取る
        registerPlugin(UpdaterPlugin.class); // 設定の「更新する」で新しい APK を入れる
        registerPlugin(KeepPlugin.class); // 同期先と鍵の控えを WebView の外に置く
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        WebView webView = bridge.getWebView();
        allowIsolation(webView);

        // アプリ内の各ファイルを返すときに、分離のためのヘッダーを付け足す
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse res = super.shouldInterceptRequest(view, request);
                if (res != null) {
                    Map<String, String> h = res.getResponseHeaders() == null
                        ? new HashMap<>()
                        : new HashMap<>(res.getResponseHeaders());
                    h.put("Document-Isolation-Policy", "isolate-and-credentialless");
                    h.put("Cross-Origin-Opener-Policy", "same-origin");
                    h.put("Cross-Origin-Embedder-Policy", "credentialless");
                    res.setResponseHeaders(h);
                }
                return res;
            }
        });

        // 最初のページはヘッダーなしで読み込まれているので、1回だけ読み直す
        webView.post(webView::reload);
    }

    // 共有で開かれたとき（起動時も、開いている最中も）画像を受け取り、開いている画面に知らせる
    @Override
    protected void onNewIntent(Intent intent) {
        boolean got = SharePlugin.receive(this, intent);
        super.onNewIntent(intent);
        if (got && bridge != null) bridge.triggerWindowJSEvent("appshared");
    }

    // 自分の配信元だけを、SharedArrayBuffer を使ってよい一覧に載せる
    private void allowIsolation(WebView webView) {
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)) {
                Log.w(TAG, "この端末の WebView は古いため、エンジンを動かせません（Android System WebView を更新してください）");
                return;
            }
            Profile profile = WebViewCompat.getProfile(webView);
            profile.setCrossOriginIsolatedAllowlist(Collections.singleton(ORIGIN));
        } catch (RuntimeException e) {
            Log.w(TAG, "分離の設定に失敗しました", e);
        }
    }
}
