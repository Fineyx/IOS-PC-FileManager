using Microsoft.Win32;
using QRCoder;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace WirelessFiles;

public partial class MainWindow : Window
{
    private const int PageSize = 16;
    private CancellationTokenSource? listener, transfer;
    private TaskCompletionSource<bool>? approval;
    private PhoneLink? phone;
    private readonly DispatcherTimer countdown = new() { Interval = TimeSpan.FromSeconds(1) };
    private int remaining, revision = -1, generation, page;
    private bool shared, receive, loading, more;
    private string? lastFolder;
    private record Adapter(IPAddress Address, string Name)
    {
        public override string ToString() => $"{Address}  ·  {Name}";
    }

    private sealed class Tile(Photo photo) : INotifyPropertyChanged
    {
        public Photo Photo => photo;
        public string Name => photo.Name;
        public string Hint { get; private set; } = "加载中…";
        public BitmapSource? Thumbnail { get; private set; }
        public event PropertyChangedEventHandler? PropertyChanged;
        public void Set(BitmapSource? image, string hint)
        {
            Thumbnail = image;
            Hint = hint;
            PropertyChanged?.Invoke(this, new(null));
        }
    }

    public MainWindow()
    {
        InitializeComponent();
        PairTab.IsChecked = true;
        countdown.Tick += (_, _) => PairHint.Text = $"请在手机 App 内扫码 · {Math.Max(0, --remaining)} 秒内有效";
        Closing += (_, _) => listener?.Cancel();
        Rescan(this, new());
        Buttons();
    }

    private void Navigate(object sender, RoutedEventArgs e)
    {
        PairPane.Visibility = Show(sender == PairTab);
        PhotosPane.Visibility = Show(sender == PhotosTab);
        SendPane.Visibility = Show(sender == SendTab);
        HistoryPane.Visibility = Show(sender == HistoryTab);
    }

    private static Visibility Show(bool value) => value ? Visibility.Visible : Visibility.Collapsed;

    private static bool IsLocal(IPAddress ip)
    {
        if (ip.AddressFamily != AddressFamily.InterNetwork) return false;
        var b = ip.GetAddressBytes();
        return b[0] == 10 || b[0] == 172 && b[1] is >= 16 and <= 31 || b[0] == 192 && b[1] == 168;
    }

    private void Rescan(object sender, RoutedEventArgs e)
    {
        try
        {
            var adapters = NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Count)
                .SelectMany(n => n.GetIPProperties().UnicastAddresses.Where(a => IsLocal(a.Address))
                    .Select(a => new Adapter(a.Address, n.Name))).ToList();
            Interfaces.ItemsSource = adapters;
            Interfaces.SelectedIndex = 0;
            StartButton.IsEnabled = adapters.Count > 0;
            Status.Text = adapters.Count > 0 ? "仅在可信专用网络中使用。请勿分享配对码。" : "找不到局域网 IPv4 地址。请连接 Wi-Fi 或以太网后刷新。";
        }
        catch (NetworkInformationException) { Status.Text = "读取网卡失败，请检查网络后刷新。"; }
    }

    private static BitmapImage ImageFromBytes(byte[] bytes, bool thumbnail = false)
    {
        using var stream = new MemoryStream(bytes);
        var image = new BitmapImage();
        image.BeginInit();
        image.CacheOption = BitmapCacheOption.OnLoad;
        image.StreamSource = stream;
        if (thumbnail) image.DecodePixelWidth = 320;
        image.EndInit();
        image.Freeze();
        return image;
    }

    private async void Start(object sender, RoutedEventArgs e)
    {
        if (listener != null || Interfaces.SelectedItem is not Adapter adapter) return;
        using var session = new CancellationTokenSource();
        listener = session;
        DisconnectButton.Content = "停止配对";
        DisconnectButton.Visibility = Visibility.Visible;
        Interfaces.IsEnabled = StartButton.IsEnabled = RescanButton.IsEnabled = false;
        Status.Text = "正在启动局域网服务…";
        try
        {
            await Pairing.Run(adapter.Address, data => Dispatcher.Invoke(() =>
            {
                Qr.Source = ImageFromBytes(PngByteQRCodeHelper.GetQRCode(data, QRCodeGenerator.ECCLevel.M, 8));
                Qr.Visibility = Visibility.Visible;
                PairIcon.Visibility = Visibility.Collapsed;
                DeviceState.Text = "等待扫码";
                PairTitle.Text = "扫描配对码";
                remaining = Pairing.LifetimeSeconds;
                PairHint.Text = $"请在手机 App 内扫码 · {remaining} 秒内有效";
                Status.Text = "请核对电脑和 iPhone 上的数字，只允许自己的设备连接。";
                countdown.Start();
            }), (pin, token) => Dispatcher.InvokeAsync(() => Ask(pin, token)).Task.Unwrap(),
                (link, token) => Dispatcher.InvokeAsync(() => Connected(link, token)).Task.Unwrap(), session.Token);
        }
        catch (Exception ex)
        {
            Status.Text = session.IsCancellationRequested ? "已断开。已完成的文件保留。" : ex switch
            {
                PhoneException or TimeoutException => ex.Message,
                CryptographicException => "配对或消息验证失败，请重新扫码。",
                IOException when phone == null => "无法建立连接，请检查所选网卡和专用网络防火墙权限。",
                _ => "连接已中断，请确认手机在前台、设备在同一局域网，然后重新配对。"
            };
        }
        finally
        {
            countdown.Stop();
            transfer?.Cancel();
            approval = null;
            listener = null;
            phone = null;
            shared = receive = false;
            revision = -1;
            ClearPhotos();
            Qr.Source = null;
            Pin.Text = "";
            Approval.Visibility = DisconnectButton.Visibility = Qr.Visibility = Visibility.Collapsed;
            PairIcon.Visibility = Visibility.Visible;
            PairIcon.Text = "\uE8B1";
            DeviceState.Text = "未连接";
            DeviceState.Foreground = (Brush)FindResource("Soft");
            PairTitle.Text = "等待配对";
            PairHint.Text = "每次连接需要新的配对码。";
            PairTab.IsChecked = true;
            PhotosTab.IsEnabled = SendTab.IsEnabled = false;
            Interfaces.IsEnabled = RescanButton.IsEnabled = true;
            StartButton.IsEnabled = transfer == null;
            Buttons();
        }
    }

    private async Task<bool> Ask(string pin, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        countdown.Stop();
        Qr.Source = null;
        Qr.Visibility = Visibility.Collapsed;
        Approval.Visibility = Visibility.Visible;
        PairTitle.Text = "允许此 iPhone 连接？";
        PairHint.Text = "请确认两端显示的数字一致";
        Pin.Text = pin.Insert(3, " ");
        DeviceState.Text = "待确认";
        PairTab.IsChecked = true;
        approval = new(TaskCreationOptions.RunContinuationsAsynchronously);
        return await approval.Task.WaitAsync(token);
    }

    private void Allow(object sender, RoutedEventArgs e) => approval?.TrySetResult(true);
    private void Deny(object sender, RoutedEventArgs e) => approval?.TrySetResult(false);
    private void Disconnect(object sender, RoutedEventArgs e) => listener?.Cancel();

    private async Task Connected(PhoneLink link, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        phone = link;
        Pin.Text = "";
        Approval.Visibility = Visibility.Collapsed;
        PairIcon.Visibility = Visibility.Visible;
        PairIcon.Text = "\uE73E";
        PairTitle.Text = "iPhone 已连接";
        PairHint.Text = "请在手机上开启照片共享或允许收件。";
        DisconnectButton.Content = "断开连接";
        PhotosTab.IsEnabled = SendTab.IsEnabled = true;
        PhotosTab.IsChecked = true;
        DeviceState.Text = "已连接";
        DeviceState.Foreground = Brushes.SeaGreen;
        Status.Text = "已加密连接。请保持手机 App 在前台。";
        while (true)
        {
            var (state, _) = await link.Call(new { op = "status" }, seconds: 5);
            token.ThrowIfCancellationRequested();
            if (revision != state.Revision || shared != state.Shared || receive != state.Receive)
            {
                bool reload = revision != state.Revision || shared != state.Shared;
                revision = state.Revision;
                shared = state.Shared;
                receive = state.Receive;
                if (reload)
                {
                    ClearPhotos();
                    if (shared) _ = LoadPage(0);
                }
                Buttons();
            }
            await Task.Delay(1100, token);
        }
    }

    private void ClearPhotos()
    {
        generation++;
        Gallery.Items.Clear();
        page = 0;
        loading = more = false;
        EmptyGallery.Text = "请在 iPhone 上打开「共享照片」。\n电脑只能访问你授权的照片。";
    }

    private async Task LoadPage(int index)
    {
        if (phone is not { } link || !shared) return;
        var version = ++generation;
        page = index;
        loading = true;
        more = false;
        Gallery.Items.Clear();
        EmptyGallery.Text = "正在获取照片…";
        Buttons();
        try
        {
            var (list, _) = await link.Call(new { op = "list", offset = index * PageSize, revision });
            if (version != generation || !list.Shared || list.Revision != revision) return;
            if (list.Items == null || list.Items.Length > PageSize ||
                list.Items.Any(p => p?.Id is not { Length: > 0 and <= 96 } || p.Name is not { Length: > 0 and <= 255 }))
                throw new InvalidDataException("照片列表格式错误。");
            more = list.More;
            EmptyGallery.Text = list.Items.Length == 0 ? "没有可见照片，请在手机上检查授权范围。" : "";
            var tiles = list.Items.Select(p => new Tile(p)).ToArray();
            foreach (var tile in tiles) Gallery.Items.Add(tile);
            if (tiles.Length > 0) Gallery.ScrollIntoView(tiles[0]);
            foreach (var tile in tiles)
            {
                if (version != generation) return;
                try
                {
                    var (info, bytes) = await link.Call(new { op = "thumb", id = tile.Photo.Id });
                    if (version != generation || !info.Shared || info.Revision != revision) return;
                    var image = await Task.Run(() => ImageFromBytes(bytes, true));
                    if (version == generation) tile.Set(image, "");
                }
                catch (PhoneException ex) { tile.Set(null, ex.Message); }
                catch (Exception ex) when (ex is NotSupportedException or FileFormatException or ArgumentException)
                { tile.Set(null, "无法显示预览"); }
            }
        }
        catch (Exception ex)
        {
            if (version == generation)
                EmptyGallery.Text = ex is PhoneException ? ex.Message : "照片加载失败，请刷新或重新连接。";
        }
        finally
        {
            if (version == generation) { loading = false; Buttons(); }
        }
    }

    private void Buttons()
    {
        bool idle = transfer == null;
        int selected = Gallery.SelectedItems.Count;
        int count = Gallery.Items.Count;
        SelectionLabel.Text = $"已选 {selected} / {count} 项";
        SelectButton.Content = selected != 0 && selected == count ? "取消全选" : "本页全选";
        SelectButton.IsEnabled = idle && count > 0;
        DownloadButton.IsEnabled = idle && selected > 0 && shared;
        PreviousButton.IsEnabled = idle && !loading && page > 0;
        NextButton.IsEnabled = idle && !loading && more;
        RefreshButton.IsEnabled = idle && shared && !loading;
        PageLabel.Text = $"第 {page + 1} 页";
        ChooseButton.IsEnabled = idle && receive;
        SendHint.Text = receive ? "将文件拖到此处" : "请在手机上开启「允许接收」";
        Progress.Visibility = CancelButton.Visibility = Show(!idle);
        EmptyHistory.Visibility = Show(History.Items.Count == 0);
    }

    private async void Previous(object sender, RoutedEventArgs e) => await LoadPage(page - 1);
    private async void Next(object sender, RoutedEventArgs e) => await LoadPage(page + 1);
    private async void Refresh(object sender, RoutedEventArgs e) => await LoadPage(0);
    private void UpdateSelection(object sender, SelectionChangedEventArgs e) => Buttons();
    private void SelectPage(object sender, RoutedEventArgs e)
    {
        if (Gallery.SelectedItems.Count == Gallery.Items.Count) Gallery.UnselectAll();
        else Gallery.SelectAll();
    }

    private async void Download(object sender, RoutedEventArgs e)
    {
        var selected = Gallery.SelectedItems.Cast<Tile>().Select(t => t.Photo).ToArray();
        var folder = new OpenFolderDialog { Title = "选择照片保存位置", InitialDirectory =
            lastFolder ?? Environment.GetFolderPath(Environment.SpecialFolder.MyPictures) };
        var original = phone;
        if (folder.ShowDialog(this) != true || original != phone || !shared) return;
        lastFolder = folder.FolderName;
        await RunBatch(selected, "导出", p => p.Name,
            async (link, p, progress, token) => Path.Combine(folder.FolderName,
                await Transfers.Download(link, p, folder.FolderName, progress, token)));
    }

    private async void ChooseFiles(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFileDialog { Multiselect = true, Title = "选择发送到 iPhone 的文件" };
        var original = phone;
        if (dialog.ShowDialog(this) == true && original == phone && receive) await Send(dialog.FileNames);
    }

    private void DragFiles(object sender, DragEventArgs e)
    {
        e.Effects = ChooseButton.IsEnabled && e.Data.GetDataPresent(DataFormats.FileDrop)
            ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    private async void DropFiles(object sender, DragEventArgs e)
    {
        if (ChooseButton.IsEnabled && e.Data.GetData(DataFormats.FileDrop) is string[] files)
            await Send(files);
    }

    private Task Send(string[] paths)
    {
        if (paths.Any(p => !File.Exists(p)))
        {
            Status.Text = "只能选择可读的普通文件，暂不支持发送整个文件夹。";
            return Task.CompletedTask;
        }
        return RunBatch(paths, "发送", p => Path.GetFileName(p),
            async (link, p, progress, token) => "iPhone 收件箱 · " + await Transfers.Upload(link, p, progress, token));
    }

    private void CancelTransfer(object sender, RoutedEventArgs e) => transfer?.Cancel();

    private async Task RunBatch<T>(T[] items, string verb, Func<T, string> title,
        Func<PhoneLink, T, IProgress<double>, CancellationToken, Task<string>> run)
    {
        if (transfer != null || listener == null || phone is not { } link || items.Length == 0) return;
        using var batch = CancellationTokenSource.CreateLinkedTokenSource(listener.Token);
        transfer = batch;
        Buttons();
        int completed = 0, errors = 0;
        try
        {
            for (int i = 0; i < items.Length && !batch.IsCancellationRequested; i++)
            {
                var item = items[i];
                var name = title(item);
                Progress.Value = 0;
                Status.Text = $"{verb} {i + 1}/{items.Length}   {name}";
                var progress = new Progress<double>(p => Progress.Value = Math.Clamp(p, 0, 100));
                try
                {
                    var result = await Task.Run(() => run(link, item, progress, batch.Token));
                    History.Items.Insert(0, new { Title = $"{verb}完成", Detail = result });
                    completed++;
                }
                catch (Exception) when (batch.IsCancellationRequested) { break; }
                catch (Exception ex)
                {
                    string reason = ex switch
                    {
                        PhoneException or InvalidDataException => ex.Message,
                        UnauthorizedAccessException => "没有访问该位置的权限。",
                        IOException => "读写失败，请检查网络、文件占用或磁盘空间。",
                        _ => "传输中断，请检查连接或重新配对。"
                    };
                    History.Items.Insert(0, new { Title = $"{verb}失败", Detail = reason });
                    errors++;
                    if (ex is not (PhoneException or InvalidDataException)) break;
                }
                EmptyHistory.Visibility = Visibility.Collapsed;
            }
        }
        finally
        {
            transfer = null;
            Status.Text = $"{verb}完成 {completed} 项，失败 {errors} 项，未完成 {items.Length - completed - errors} 项。"
                + (errors > 0 ? "  请查看传输记录。" : "");
            if (listener == null) StartButton.IsEnabled = Interfaces.SelectedItem != null;
            Buttons();
        }
    }
}
