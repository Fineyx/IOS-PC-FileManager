using System.Diagnostics;
using System.Net;
using WirelessFiles;

static void Check(bool ok, string what)
{
    if (!ok) throw new Exception("Failed: " + what);
}

static async Task Reject<T>(Func<Task> action) where T : Exception
{
    try { await action(); } catch (T) { return; }
    throw new Exception($"Expected {typeof(T).Name}");
}

using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
var stop = deadline.Token;
using var peer = Process.Start(new ProcessStartInfo("node", "tests/phone.cjs")
{
    UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, CreateNoWindow = true
}) ?? throw new Exception("No Node.js");
async Task Command(string cmd)
{
    await peer.StandardInput.WriteLineAsync(cmd);
    Check(await peer.StandardOutput.ReadLineAsync(stop) == "ok", "phone adapter");
}

var dir = Directory.CreateTempSubdirectory("WirelessFiles-test-");
var progress = new Progress<double>();
try
{
    void Connect(string qr) => peer.StandardInput.WriteLine(qr);
    await Reject<PhoneException>(() => Pairing.Run(IPAddress.Loopback, Connect,
        (_, _) => Task.FromResult(false), (_, _) => throw new Exception("Unexpected connection"), stop));
    await Command("next");
    Console.WriteLine("PASS 1  Rejected pairing opens no session");
    await Pairing.Run(IPAddress.Loopback, Connect, (pin, _) => Task.FromResult(pin.Length == 6), async (phone, token) =>
    {
        var (before, _) = await phone.Call(new { op = "status" });
        Check(!before.Shared && !before.Receive, "default deny");
        await Reject<PhoneException>(() => phone.Call(new { op = "list", offset = 0, revision = before.Revision }));
        await Reject<PhoneException>(() => phone.Call(new { op = "put", size = 1, name = "test.pdf" }));
        await Command("grant");
        var (state, _) = await phone.Call(new { op = "status" });
        var (list, _) = await phone.Call(new { op = "list", offset = 0, revision = state.Revision });
        Check(list.Items?.Length == 3 && !list.More, "limited photos");
        var photo = list.Items![0];
        var (_, jpeg) = await phone.Call(new { op = "thumb", id = photo.Id });
        Check(jpeg.SequenceEqual(new byte[] { 255, 216, 255, 217 }), "thumbnail");
        await Reject<PhoneException>(() => phone.Call(new { op = "get", id = list.Items[2].Id }));
        await Reject<PhoneException>(() => phone.Call(new { op = "get", id = "../not-shared" }));
        await Command("revoke");
        await Reject<PhoneException>(() => phone.Call(new { op = "get", id = photo.Id }));
        Check((await phone.Call(new { op = "status" })).Reply.Receive, "unrelated access survives");
        Console.WriteLine("PASS 2  Encrypted handshake, limited list, thumbnail, cloud-only and revoked IDs");

        await Command("grant");
        state = (await phone.Call(new { op = "status" })).Reply;
        list = (await phone.Call(new { op = "list", offset = 0, revision = state.Revision })).Reply;
        photo = list.Items![0];
        var first = Path.Combine(dir.FullName, photo.Name);
        await File.WriteAllTextAsync(first, "original", token);
        var saved = await Transfers.Download(phone, photo, dir.FullName, progress, token);
        Check(saved == "风景 (1).HEIC" && File.ReadAllText(first) == "original", "collision");
        var content = File.ReadAllBytes(Path.Combine(dir.FullName, saved));
        Check(content.Length == 524305 && content.Select((b, i) => b == i % 251).All(b => b), "multi-chunk bytes");
        await Command("bad-hash");
        await Reject<InvalidDataException>(() => Transfers.Download(phone, photo, dir.FullName, progress, token));
        await Command("revoke-on-read");
        await Reject<PhoneException>(() => Transfers.Download(phone, photo, dir.FullName, progress, token));
        Check(dir.GetFiles().Length == 2, "no partial or corrupt files");
        Check(!Transfers.IsPhotoName("../escape.jpg") && !Transfers.IsPhotoName("CON.jpg") &&
              !Transfers.IsPhotoName("x.exe") && !Transfers.IsPhotoName(@"C:\bad.png"), "unsafe paths");
        Console.WriteLine("PASS 3  Multi-chunk photo, no overwrite, hash failure, mid-read revocation, paths");

        await Reject<PhoneException>(() => phone.Call(new { op = "put", name = "../bad", size = 0 }));
        await phone.Call(new { op = "put", name = "broken.pdf", size = 1 });
        await phone.Call(new { op = "write", offset = 0 }, new byte[] { 1 });
        await Reject<PhoneException>(() => phone.Call(new { op = "commit", sha256 = "incorrect" }));
        var file = Path.Combine(dir.FullName, "资料.pdf");
        await File.WriteAllBytesAsync(file, content, token);
        await Transfers.Upload(phone, file, progress, token);
        await File.WriteAllBytesAsync(file, [], token);
        await Transfers.Upload(phone, file, progress, token);
        await Command("verify-inbox");
        Console.WriteLine("PASS 4  Reverse transfer, empty file, collision, unsafe names and invalid digest");
    }, stop);
}
finally
{
    peer.StandardInput.Close();
    if (!peer.WaitForExit(3000)) peer.Kill();
    foreach (var f in dir.GetFiles()) f.Delete();
    dir.Delete();
}
