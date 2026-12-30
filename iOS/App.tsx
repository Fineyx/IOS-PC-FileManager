import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, FlatList, Linking, Pressable, ScrollView,
  StatusBar, StyleSheet, Switch, Text, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Image } from 'expo-image';
import { useKeepAwake } from 'expo-keep-awake';
import * as Media from 'expo-media-library';
import { shareAsync } from 'expo-sharing';
import { SymbolView } from 'expo-symbols';
import { Device, photos, receivedFiles } from './device';
import { invitation, Link, PairState } from './link';

const blue = '#175CCE';
const ink = '#152841';
type IconName = React.ComponentProps<typeof SymbolView>['name'];

function Icon({ name, size = 22, color = blue }: { name: IconName; size?: number; color?: string }) {
  return <SymbolView name={name} size={size} tintColor={color} style={{ width: size, height: size }} />;
}

function Action({ title, onPress, quiet, danger, disabled }: {
  title: string; onPress: () => void; quiet?: boolean; danger?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.action, (quiet || danger) && s.white, { opacity: disabled ? 0.45 : pressed ? 0.72 : 1 }]}>
      <Text style={[s.actionText, quiet && s.link, danger && s.danger]}>{title}</Text>
    </Pressable>
  );
}

function Heading({ title, back }: { title: string; back?: () => void }) {
  return <View style={s.heading}>
    {back && <Pressable accessibilityRole="button" accessibilityLabel="返回" hitSlop={14} onPress={back}>
      <Icon name="chevron.left" />
    </Pressable>}
    <Text style={s.title}>{title}</Text>
  </View>;
}

function settings(message: string) {
  Alert.alert('需要授权', message, [
    { text: '取消', style: 'cancel' }, { text: '系统设置', onPress: () => void Linking.openSettings() },
  ]);
}

function Awake() {
  useKeepAwake();
  return null;
}

function Album({ device, limited, back }: { device: Device; limited: boolean; back: () => void }) {
  const [assets, setAssets] = useState<Media.AssetMetadata[]>([]);
  const [chosen, setChosen] = useState(() => {
    const current = device.selection;
    return new Map(Array.isArray(current) ? current.map(m => [m.id, m]) : []);
  });
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [hint, setHint] = useState('');

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setAssets([]);
    photos(page * 36, 37).then(items => {
      if (cancelled) return;
      setMore(items.length > 36);
      setHint(items.length ? '' : '没有可用照片，请检查照片权限。');
      setAssets(items.slice(0, 36));
    }).catch(() => {
      if (!cancelled) setHint('无法加载照片，请检查系统权限。');
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [page]);

  function toggle(item: Media.AssetMetadata) {
    const next = new Map(chosen);
    if (next.has(item.id)) next.delete(item.id);
    else next.set(item.id, item);
    setChosen(next);
  }

  function shareLibrary() {
    Alert.alert('共享系统允许的全部照片？', limited
      ? '电脑可以浏览并导出你在系统中允许 Expo Go 访问的全部照片。'
      : '当前 Expo Go 有完整相册权限。该电脑将能浏览并导出相册中的所有可见照片。', [
      { text: '取消', style: 'cancel' },
      { text: '确认共享', onPress: () => { device.setPhotos('library'); back(); } },
    ]);
  }

  async function adjust() {
    device.setPhotos(null);
    back();
    try { await Media.presentPermissionsPicker(['photo']); }
    catch { settings('请在系统设置中调整 Expo Go 的照片访问范围。'); }
  }

  return <>
    <Heading title="选择共享照片" back={back} />
    <Text style={s.hint}>电脑可以浏览和导出你选中的照片。修改后点底部按钮生效。</Text>
    <View style={s.pager}>
      <Pressable accessibilityRole="button" hitSlop={9} onPress={shareLibrary}>
        <Text style={s.link}>共享系统允许的全部照片</Text>
      </Pressable>
      {limited && <Pressable accessibilityRole="button" hitSlop={9} onPress={adjust}>
        <Text style={s.link}>调整系统授权</Text>
      </Pressable>}
    </View>
    <FlatList key={page} data={assets} numColumns={3} extraData={chosen} keyExtractor={m => m.id}
      ListEmptyComponent={busy ? <ActivityIndicator color={blue} /> : <Text style={s.hint}>{hint}</Text>}
      renderItem={({ item }) => {
        const checked = chosen.has(item.id);
        return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }}
          accessibilityLabel={item.filename ?? '照片'} style={s.photo} onPress={() => toggle(item)}>
          <Image style={StyleSheet.absoluteFill} recyclingKey={item.id} source={{ uri: item.id }} contentFit="cover" />
          <View style={[s.mark, checked && s.checked]}>
            {checked && <Icon name="checkmark" size={13} color="white" />}
          </View>
        </Pressable>;
      }} />
    <View style={s.pager}>
      <Pressable disabled={busy || !page} hitSlop={10} accessibilityRole="button" onPress={() => setPage(page - 1)}>
        <Text style={page && !busy ? s.link : s.hint}>上一页</Text>
      </Pressable>
      <Text style={s.hint}>第 {page + 1} 页</Text>
      <Pressable disabled={busy || !more} hitSlop={10} accessibilityRole="button" onPress={() => setPage(page + 1)}>
        <Text style={more && !busy ? s.link : s.hint}>下一页</Text>
      </Pressable>
    </View>
    <Action title={chosen.size ? '共享选中的 ' + chosen.size + ' 张照片' : '关闭照片共享'}
      onPress={() => { device.setPhotos(chosen.size ? Array.from(chosen.values()) : null); back(); }} />
  </>;
}

function Client() {
  const [state, setState] = useState<PairState>();
  const [view, setView] = useState<'home' | 'camera' | 'album' | 'inbox'>('home');
  const [message, setMessage] = useState('');
  const [limited, setLimited] = useState(false);
  const [, refresh] = useState(0);
  const [permission, askCamera] = useCameraPermissions();
  const current = useRef<{ link: Link; device: Device } | null>(null);
  const scanning = useRef(false);
  const device = current.current?.device;
  const online = state?.stage === 'online' && !!device;
  const shared = device?.status().shared ?? false;
  const receive = device?.status().receive ?? false;
  const idle = !device?.activity;
  const inbox = useMemo(() => {
    try { return receivedFiles(); } catch { return null; }
  }, [idle, view, device]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background') current.current?.link.close('App 已进入后台，请重新连接。');
    });
    return () => { sub.remove(); current.current?.link.close(); };
  }, []);

  useEffect(() => {
    if (!device || (!shared && view !== 'album')) return;
    const sub = Media.addListener(change => {
      if (!change.hasIncrementalChanges || change.deletedAssets?.length) {
        device.setPhotos(null);
        setView('home');
        setMessage('相册范围已变化，已停止共享，请重新选择。');
      }
    });
    return () => sub.remove();
  }, [device, shared, view]);

  async function openCamera() {
    try {
      const access = permission?.granted ? permission : await askCamera();
      if (!access.granted) { settings('请允许 Expo Go 使用相机扫描电脑配对码。'); return; }
      setMessage('');
      scanning.current = true;
      setView('camera');
    } catch { setMessage('无法打开相机，请检查相机权限。'); }
  }

  function scan(value: string) {
    if (!scanning.current || current.current) return;
    const pair = invitation(value);
    if (!pair) { setMessage('请扫描 Windows 文件管理器里的配对码。'); return; }
    scanning.current = false;
    setView('home');
    setMessage('');
    const phone = new Device(() => refresh(i => i + 1));
    const link = new Link(phone, setState, reason => {
      current.current = null;
      setState(undefined);
      setView('home');
      setMessage(reason);
    });
    current.current = { link, device: phone };
    void link.connect(pair);
  }

  async function choosePhotos() {
    try {
      const result = await Media.requestPermissionsAsync();
      if (!device || current.current?.device !== device) return;
      if (!result.granted) { settings('请至少允许 Expo Go 访问部分照片。'); return; }
      setLimited(result.accessPrivileges === 'limited');
      setMessage('');
      setView('album');
    } catch { setMessage('未能读取系统相册权限。'); }
  }

  const home = () => { setView('home'); scanning.current = false; };
  const stop = () => current.current?.link.close();
  const scope = device?.selection;

  return <SafeAreaView style={s.screen}>
    <StatusBar barStyle="dark-content" />
    {online && <Awake />}
    {view === 'camera' ? <>
      <Heading title="扫码连接电脑" back={home} />
      <Text style={s.hint}>在 Windows 客户端点「生成配对码」，将二维码放在镜头中央。</Text>
      <View style={s.camera}>
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={event => scan(event.data)}
          onMountError={() => { home(); setMessage('相机启动失败，请重试。'); }} />
      </View>
      {!!message && <Text style={s.notice}>{message}</Text>}
      <Action quiet title="取消" onPress={home} />
    </> : view === 'album' && device ?
      <Album device={device} limited={limited} back={home} /> :
      view === 'inbox' ? <>
        <Heading title="收件箱" back={home} />
        <Text style={s.hint}>点文件打开系统共享菜单，可另存到「文件」。切换 App 会断开连接。</Text>
        <FlatList data={inbox ?? []} style={s.inbox} keyExtractor={file => file.uri}
          ListEmptyComponent={<Text style={s.notice}>{inbox ? '暂无收到的文件' : '读取收件箱失败'}</Text>}
          renderItem={({ item }) => <Pressable accessibilityRole="button" style={s.row} onPress={async () => {
            try { await shareAsync(item.uri); } catch { Alert.alert('无法打开文件', '请检查文件是否仍然存在。'); }
          }}>
            <Icon name="doc" /><View style={s.flex}>
              <Text style={s.rowTitle} numberOfLines={2}>{item.name}</Text>
              <Text style={s.hint}>{(item.size / 1024 / 1024).toFixed(2)} MB</Text>
            </View><Icon name="square.and.arrow.up" />
          </Pressable>} />
      </> : <ScrollView contentContainerStyle={s.scroll}>
        <Heading title={online ? '连接与共享' : '无线文件管理器'} />
        {!state ? <>
          <View style={s.hero}>
            <View style={s.emblem}><Icon name="desktopcomputer" size={44} /></View>
            <Text style={s.heroTitle}>连接你的 Windows 电脑</Text>
            <Text style={[s.hint, s.center]}>在同一局域网内，扫描电脑上的配对码。{'\n'}共享范围由你决定，断开后自动关闭。</Text>
            <Action title="扫码连接电脑" onPress={openCamera} />
          </View>
        </> : !online ? <View style={s.hero}>
          {state.stage === 'connecting' ? <ActivityIndicator size="large" color={blue} /> : <Icon name="lock.shield" size={40} />}
          <Text style={s.heroTitle}>{state.name || '正在连接电脑…'}</Text>
          {state.pin && <Text selectable style={s.pin}>{state.pin.slice(0, 3)} {state.pin.slice(3)}</Text>}
          <Text style={[s.hint, s.center]}>{state.pin ? '确认两端数字一致，再在电脑上允许连接。' : '请保持网络畅通。'}</Text>
          <Action quiet title="取消连接" onPress={stop} />
        </View> : <>
          <View style={[s.card, s.row]}>
            <View style={s.badge}><Icon name="desktopcomputer" size={25} /></View>
            <View style={s.flex}><Text style={s.rowTitle}>{state.name}</Text>
              <Text style={s.connected}>已连接 · 局域网加密传输</Text></View>
          </View>
          <Text style={s.label}>本次共享</Text>
          <View style={s.card}>
            <View style={s.row}>
              <Icon name="photo.on.rectangle" />
              <Pressable accessibilityRole="button" onPress={choosePhotos} style={s.flex}>
                <Text style={s.rowTitle}>共享照片</Text>
                <Text style={s.link}>{scope === 'library' ? '系统已授权的照片' :
                  scope ? '已选 ' + scope.length + ' 张 · 调整范围' : '选择共享范围'}</Text>
              </Pressable>
              <Switch accessibilityLabel="共享照片" value={shared}
                onValueChange={value => value ? void choosePhotos() : device.setPhotos(null)} />
            </View>
            <View style={[s.row, s.separate]}>
              <Icon name="tray.and.arrow.down" />
              <View style={s.flex}><Text style={s.rowTitle}>允许接收</Text>
                <Text style={s.hint}>仅存入 App 收件箱</Text></View>
              <Switch accessibilityLabel="允许接收" value={receive} onValueChange={v => device.setReceive(v)} />
            </View>
          </View>
          {!!device.activity && <View style={[s.card, s.row]}><ActivityIndicator color={blue} />
            <Text style={[s.flex, s.link]} numberOfLines={2}>{device.activity}</Text></View>}
        </>}
        {(!state || online) && <Pressable accessibilityRole="button" style={[s.card, s.row]} onPress={() => setView('inbox')}>
          <Icon name="tray.full" /><Text style={[s.rowTitle, s.flex]}>收件箱</Text>
          <Text style={s.hint}>{inbox ? inbox.length + ' 个文件' : '读取失败'}</Text>
          <Icon name="chevron.right" size={15} color="#75859A" />
        </Pressable>}
        {!!message && <Text style={s.notice} accessibilityLiveRegion="polite">{message}</Text>}
        {online && <>
          <Text style={s.hint}>传输期间请保持此页面在前台。锁屏或切换 App 后需要重新配对。收件箱中的文件请及时另存。</Text>
          <Action danger title="断开连接" onPress={stop} />
        </>}
      </ScrollView>}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><Client /></SafeAreaProvider>;
}

const s = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, backgroundColor: '#F2F5FA', paddingBottom: 10 },
  scroll: { flexGrow: 1, gap: 17, paddingBottom: 16 },
  flex: { flex: 1, gap: 5 },
  white: { backgroundColor: 'white' },
  center: { textAlign: 'center' },
  heading: { paddingTop: 15, paddingBottom: 10, flexDirection: 'row', gap: 15, alignItems: 'center' },
  title: { fontSize: 28, fontWeight: '700', color: ink, letterSpacing: -0.6 },
  hero: { padding: 22, paddingVertical: 32, gap: 21, backgroundColor: 'white', borderRadius: 23, alignItems: 'center' },
  heroTitle: { color: ink, fontWeight: '600', fontSize: 20, textAlign: 'center' },
  emblem: { width: 85, height: 85, backgroundColor: '#EAF2FF', borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
  pin: { fontSize: 38, fontWeight: '700', color: blue, letterSpacing: 2, fontVariant: ['tabular-nums'] },
  hint: { color: '#576984', fontSize: 14, lineHeight: 21 },
  notice: { fontSize: 14, lineHeight: 22, color: '#764515', borderRadius: 11, padding: 13, backgroundColor: '#FFF4E0' },
  action: { backgroundColor: blue, minHeight: 50, borderRadius: 14, paddingHorizontal: 14,
    alignSelf: 'stretch', justifyContent: 'center', alignItems: 'center' },
  actionText: { fontSize: 16, color: 'white', fontWeight: '600' },
  link: { color: blue, lineHeight: 21, fontSize: 14 },
  danger: { color: '#C22D35' },
  label: { fontSize: 14, marginLeft: 5, marginTop: 5, marginBottom: -9, color: '#55677E' },
  card: { borderRadius: 17, paddingHorizontal: 16, backgroundColor: 'white' },
  badge: { width: 46, height: 46, borderRadius: 13, backgroundColor: '#E9F2FF', alignItems: 'center', justifyContent: 'center' },
  connected: { color: '#08765C', fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 66, paddingVertical: 15 },
  rowTitle: { fontSize: 17, fontWeight: '600', color: ink },
  separate: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#CED7E4' },
  inbox: { marginTop: 16 },
  camera: { overflow: 'hidden', borderRadius: 23, aspectRatio: 1, marginVertical: 20, backgroundColor: ink },
  pager: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 17, gap: 8, flexWrap: 'wrap' },
  photo: { width: '32%', aspectRatio: 1, overflow: 'hidden', borderRadius: 9, margin: '0.66%', backgroundColor: '#D6DFED' },
  mark: { position: 'absolute', right: 6, bottom: 6, width: 23, height: 23, borderRadius: 12, borderWidth: 1.6,
    borderColor: 'white', backgroundColor: '#00000033', alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: blue },
});
