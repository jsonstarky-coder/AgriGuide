import React, { useRef, useState, useEffect } from 'react';
import { BackHandler, View, Text, ActivityIndicator, StatusBar, StyleSheet, PermissionsAndroid, Platform, Linking, TouchableOpacity, ScrollView, AppState } from 'react-native';
import { WebView } from 'react-native-webview';
import WEBAPP from './webapp'; // the whole AgriGuide web app, stored inside the APK (made by build-webapp.js)

// The speech add-on is loaded carefully: if it is missing, the app still opens and only the microphone is unavailable.
let Speech = null;
try { Speech = require('expo-speech-recognition').ExpoSpeechRecognitionModule; } catch (e) {}

// The whole app interface lives inside the app (ui/index.html, bundled into webapp.js), so it opens with no internet.
// This address is only where the app sends its data requests when there is a connection.
const SITE = 'https://agriguide-3ik4.onrender.com';

const P = PermissionsAndroid.PERMISSIONS;
const PERMS = { geolocation: P.ACCESS_FINE_LOCATION, camera: P.CAMERA, microphone: P.RECORD_AUDIO };

// real phone permissions, shown and controlled from the Settings page
const NATIVE_PERMS = {
  location: [P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION],
  camera: [P.CAMERA],
  microphone: [P.RECORD_AUDIO],
  notifications: Platform.OS === 'android' && Platform.Version >= 33 && P.POST_NOTIFICATIONS ? [P.POST_NOTIFICATIONS] : [],
};
const blockedMap = {}; // permissions the phone will no longer ask about (the user must use phone settings)
async function permStatus(name) {
  const list = NATIVE_PERMS[name] || [];
  if (!list.length) return name === 'notifications' ? 'granted' : 'prompt'; // older phones need no permission for notifications
  try { for (const p of list) { if (await PermissionsAndroid.check(p)) return 'granted'; } } catch (e) {}
  return blockedMap[name] ? 'blocked' : 'prompt';
}
async function permRequest(name) {
  const list = NATIVE_PERMS[name] || [];
  if (!list.length) return permStatus(name);
  try {
    const vals = Object.values(await PermissionsAndroid.requestMultiple(list));
    if (vals.includes('granted')) { blockedMap[name] = false; return 'granted'; }
    if (vals.includes('never_ask_again')) { blockedMap[name] = true; return 'blocked'; }
  } catch (e) {}
  return 'prompt';
}

// Runs inside the page before it loads
const INJECT = `
(function () {
  var post = function (o) { try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch (e) {} };

  // report page errors and tell the app when the page has started
  window.addEventListener('error', function (e) { post({ t: 'err', m: String((e && e.message) || 'error').slice(0, 300) }); });
  window.addEventListener('unhandledrejection', function (e) { post({ t: 'err', m: String((e && e.reason && e.reason.message) || e.reason || 'rejection').slice(0, 300) }); });
  var tries = 0, iv = setInterval(function () {
    var r = document.getElementById('root');
    if (r && r.children.length) { post({ t: 'ready' }); clearInterval(iv); } else if (++tries > 80) clearInterval(iv);
  }, 250);

  // 1. remove the flash that appears when tapping buttons and icons
  var css = '*{-webkit-tap-highlight-color:transparent !important}button:focus,a:focus,[role=button]:focus{outline:none !important}';
  var addCss = function () { var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); };
  if (document.head) addCss(); else document.addEventListener('DOMContentLoaded', addCss);

  // 2. voice input: the browser speech feature does not exist here, so use the phone's own
  var active = null;
  function SR() { this.lang = 'en-US'; this.interimResults = false; this.continuous = false; this.onresult = null; this.onend = null; this.onerror = null; }
  SR.prototype.start = function () { active = this; post({ t: 'sr-start', lang: this.lang, interim: !!this.interimResults }); };
  SR.prototype.stop = function () { post({ t: 'sr-stop' }); };
  SR.prototype.abort = function () { post({ t: 'sr-stop' }); };
  window.SpeechRecognition = SR; window.webkitSpeechRecognition = SR;
  window.__sr = {
    result: function (text) { if (active && active.onresult) active.onresult({ results: [[{ transcript: text, confidence: 1 }]] }); },
    end: function () { var a = active; active = null; if (a && a.onend) a.onend({}); },
    error: function (err) { if (active && active.onerror) active.onerror({ error: err }); }
  };

  // 3. let the Settings page see the real Android permission state
  var pend = {}, n = 0;
  var query = function (d) { return new Promise(function (res) { var id = ++n; pend[id] = res; post({ t: 'perm', id: id, name: d && d.name }); }); };
  try { Object.defineProperty(navigator, 'permissions', { value: { query: query }, configurable: true }); } catch (e) {}
  window.__perm = function (id, state) { var r = pend[id]; if (r) { delete pend[id]; r({ state: state, onchange: null }); } };
})();
true;
`;

class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { e: null }; }
  static getDerivedStateFromError(e) { return { e }; }
  render() {
    if (this.state.e) {
      return (
        <ScrollView style={s.fill} contentContainerStyle={{ padding: 20 }}>
          <Text style={s.title}>AgriGuide could not start</Text>
          <Text style={s.msg}>Please send a screenshot of this message to the developer.</Text>
          <Text selectable style={s.err}>{String((this.state.e && this.state.e.stack) || this.state.e)}</Text>
        </ScrollView>
      );
    }
    return this.props.children;
  }
}

function App() {
  const web = useRef(null);
  const readyRef = useRef(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [key, setKey] = useState(0);
  const [problem, setProblem] = useState(null);
  const [lastErr, setLastErr] = useState('');

  const run = js => { if (web.current) web.current.injectJavaScript(js + ';true;'); };

  // if the page has not started after 12 seconds, show what went wrong instead of a blank screen
  useEffect(() => {
    readyRef.current = false; setProblem(null);
    const t = setTimeout(() => { if (!readyRef.current) setProblem('The app did not start.'); }, 12000);
    return () => clearTimeout(t);
  }, [key]);

  // ask Android for location, camera and microphone when the app opens
  useEffect(() => {
    if (Platform.OS === 'android') {
      PermissionsAndroid.requestMultiple([P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION, P.CAMERA, P.RECORD_AUDIO]).catch(() => {});
    }
  }, []);

  // send the phone's speech results to the page
  useEffect(() => {
    if (!Speech) return undefined;
    const subs = [
      Speech.addListener('result', e => {
        const t = e.results && e.results[0] ? e.results[0].transcript : '';
        run('window.__sr&&window.__sr.result(' + JSON.stringify(t) + ')');
      }),
      Speech.addListener('end', () => run('window.__sr&&window.__sr.end()')),
      Speech.addListener('error', e => {
        run('window.__sr&&window.__sr.error(' + JSON.stringify(String((e && e.error) || 'error')) + ')');
      }),
    ];
    return () => subs.forEach(x => x.remove());
  }, []);

  // tell the page when the user comes back from the phone settings, so permission status refreshes
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') run("window.dispatchEvent(new Event('agri-app-resumed'))");
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack && web.current) { web.current.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const onMessage = async ev => {
    let m;
    try { m = JSON.parse(ev.nativeEvent.data); } catch (e) { return; }
    if (m.t === 'ready') { readyRef.current = true; setProblem(null); }
    else if (m.t === 'err') setLastErr(m.m || '');
    else if (m.t === 'p-status') {
      const o = {};
      for (const n of Object.keys(NATIVE_PERMS)) o[n] = await permStatus(n);
      run('window.__npReply&&window.__npReply(' + m.id + ',' + JSON.stringify(o) + ')');
    } else if (m.t === 'p-request') {
      const v = await permRequest(m.name);
      run('window.__npReply&&window.__npReply(' + m.id + ',' + JSON.stringify(v) + ')');
    } else if (m.t === 'p-settings') {
      try { await Linking.openSettings(); } catch (e) {}
      run('window.__npReply&&window.__npReply(' + m.id + ',true)');
    }
    else if (m.t === 'sr-start') {
      if (!Speech) { run('window.__sr&&(window.__sr.error("service-not-allowed"),window.__sr.end())'); return; }
      const p = await Speech.requestPermissionsAsync();
      if (!p.granted) { run('window.__sr&&(window.__sr.error("not-allowed"),window.__sr.end())'); return; }
      Speech.start({ lang: m.lang || 'en-US', interimResults: !!m.interim, continuous: false });
    } else if (m.t === 'sr-stop') {
      if (Speech) Speech.stop();
    } else if (m.t === 'perm') {
      let state = 'prompt';
      const perm = PERMS[m.name];
      if (perm) { try { state = (await PermissionsAndroid.check(perm)) ? 'granted' : 'prompt'; } catch (e) {} }
      run('window.__perm&&window.__perm(' + m.id + ',' + JSON.stringify(state) + ')');
    }
  };

  // links to other sites (for example Google Maps) open in the phone's own apps
  const onShouldStart = req => {
    const u = req.url || '';
    if (u.startsWith(SITE) || u.startsWith('about:') || u.startsWith('data:') || u.startsWith('blob:')) return true;
    Linking.openURL(u).catch(() => {});
    return false;
  };

  const source = { html: WEBAPP, baseUrl: SITE };

  return (
    <View style={s.fill}>
      <StatusBar barStyle="dark-content" />
      <WebView
        key={key}
        ref={web}
        source={source}
        originWhitelist={['*']}
        style={s.fill}
        injectedJavaScriptBeforeContentLoaded={INJECT}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStart}
        startInLoadingState
        renderLoading={() => (
          <View style={s.center}>
            <ActivityIndicator size="large" color="#2e7d32" />
            <Text style={s.msg}>Loading...</Text>
          </View>
        )}
        onNavigationStateChange={n => setCanGoBack(n.canGoBack)}
        onError={e => setProblem('The page could not load: ' + ((e.nativeEvent && e.nativeEvent.description) || 'unknown error'))}
        onRenderProcessGone={() => setProblem('The page stopped working.')}
        geolocationEnabled
        javaScriptEnabled
        domStorageEnabled
        allowFileAccess
        mediaPlaybackRequiresUserAction={false}
      />
      {problem ? (
        <View style={s.panel}>
          <Text style={s.title}>{problem}</Text>
          {lastErr ? <Text selectable style={s.err}>{lastErr}</Text> : null}
          <View style={s.row}>
            <TouchableOpacity style={s.btn} onPress={() => { setProblem(null); setKey(k => k + 1); }}>
              <Text style={s.btnText}>Try again</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default function Root() {
  return (
    <Boundary>
      <App />
    </Boundary>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#fff', paddingTop: 28 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#fff' },
  msg: { marginTop: 14, textAlign: 'center', color: '#333', fontSize: 16 },
  title: { fontSize: 17, fontWeight: '700', color: '#111' },
  err: { marginTop: 8, color: '#a00', fontSize: 12 },
  panel: { position: 'absolute', left: 12, right: 12, bottom: 24, backgroundColor: '#fff', borderRadius: 14, padding: 16, borderWidth: 1, borderColor: '#ccc', elevation: 8 },
  row: { flexDirection: 'row', gap: 10, marginTop: 12 },
  btn: { backgroundColor: '#2e7d32', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8 },
  btnText: { color: '#fff', fontWeight: '600' },
});
