package jp.maguro.aas.remote;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * PC の AdaptiveAIStudio のスマホの画面に出た URL（QR コードの中身と同じ）を 1 度だけ打ち、
 * 次からはアプリを開くだけでそのページを出す。頼む・進み具合を見る・出来た絵を見るのは、PC が出すページがそのまま行う。
 * アプリは住所を覚えて開くだけにし、頼みの中身には触らない（PC の側を直せば、アプリを入れ直さずに済む）。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "remote";
    private static final String KEY_URL = "url";
    private static final int RED = Color.rgb(0xD9, 0x38, 0x1E);

    private WebView web;
    private String host = "";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String url = prefs().getString(KEY_URL, "");
        if (url.isEmpty()) {
            showSetup("");
        } else {
            showPage(url);
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /** URL を打つ画面。打ち間違えても、ここに戻ればいつでも直せる */
    private void showSetup(String current) {
        web = null;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        box.setPadding(pad, pad * 2, pad, pad);

        TextView title = new TextView(this);
        title.setText("AdaptiveAIStudio に頼む");
        title.setTextSize(24);
        title.setTextColor(RED);
        box.addView(title);

        TextView how = new TextView(this);
        how.setText("PC の AdaptiveAIStudio でスマホとつなぐ画面を開くと、URL と QR コードが出ます。"
                + "スマホと PC を同じ Wi-Fi につなぎ、その URL をここに打ちます。最初の 1 回は、開いた画面でパスフレーズを入れてつなぎます。");
        how.setTextSize(15);
        how.setPadding(0, dp(12), 0, dp(12));
        box.addView(how);

        EditText field = new EditText(this);
        field.setHint("http://192.168.0.10:4174/phone.html");
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setSingleLine(true);
        field.setText(current);
        box.addView(field, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView error = new TextView(this);
        error.setTextColor(RED);
        box.addView(error);

        Button open = new Button(this);
        open.setText("開く");
        open.setOnClickListener(v -> {
            String url = field.getText().toString().trim();
            Uri u = Uri.parse(url);
            if (u.getHost() == null || !("http".equals(u.getScheme()) || "https".equals(u.getScheme()))) {
                error.setText("http:// で始まる URL を打ってください");
                return;
            }
            prefs().edit().putString(KEY_URL, url).apply();
            showPage(url);
        });
        box.addView(open);
        setContentView(box);
    }

    private void showPage(String url) {
        host = String.valueOf(Uri.parse(url).getHost());
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);

        Button change = new Button(this);
        change.setText("URL を変える");
        change.setTextSize(13);
        change.setGravity(Gravity.CENTER);
        change.setOnClickListener(v -> showSetup(prefs().getString(KEY_URL, "")));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);    // PC のページは進み具合を JavaScript で読み直す
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(false);   // 絵を押したときの別の窓は、同じ画面で開く（戻るで戻れる）
        CookieManager.getInstance().setAcceptCookie(true);   // つないだスマホは cookie で覚えられる
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (host.equals(u.getHost())) {
                    return false;   // PC の住所の中はアプリの中で開く
                }
                startActivity(new Intent(Intent.ACTION_VIEW, u));   // ほかの住所はブラウザーに渡す
                return true;
            }
        });
        box.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        box.addView(change, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(box);
        web.loadUrl(url);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

}
