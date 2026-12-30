using System.Buffers.Binary;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace WirelessFiles;

internal record Photo(string Id, string Name);
internal record Reply(bool Ok, string? Error, bool Shared, bool Receive, int Revision,
    Photo[]? Items, bool More, long Size, string? Sha256);

internal sealed class PhoneException(string message) : Exception(message);

// One request and one response at a time. No caller can consume another caller's reply.
internal sealed class PhoneLink(WebSocket socket, byte[] key, CancellationToken lifetime) : IDisposable
{
    internal const int ChunkSize = 256 * 1024;
    internal const long MaxFileSize = 2L * 1024 * 1024 * 1024;
    private const int MaxFrame = ChunkSize + 65536 + 32;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly SemaphoreSlim gate = new(1);
    private readonly AesGcm aes = new(key, 16);
    private readonly byte[] incoming = new byte[MaxFrame];
    private long sequence;

    public async Task<(Reply Reply, byte[] Data)> Call(object request, ReadOnlyMemory<byte> data = default,
        int seconds = 20)
    {
        await gate.WaitAsync(lifetime).ConfigureAwait(false);
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
            timeout.CancelAfter(TimeSpan.FromSeconds(seconds));
            var header = JsonSerializer.SerializeToUtf8Bytes(request, Json);
            var plain = new byte[4 + header.Length + data.Length];
            BinaryPrimitives.WriteInt32BigEndian(plain, header.Length);
            header.CopyTo(plain, 4);
            data.CopyTo(plain.AsMemory(4 + header.Length));
            // The out-of-band key is single-use. Bind direction and sequence to each sealed frame.
            var wire = new byte[plain.Length + 28];
            RandomNumberGenerator.Fill(wire.AsSpan(0, 12));
            aes.Encrypt(wire.AsSpan(0, 12), plain, wire.AsSpan(12, plain.Length),
                wire.AsSpan(wire.Length - 16), Encoding.ASCII.GetBytes($"wf1:pc:{sequence}"));
            await socket.SendAsync(wire.AsMemory(), WebSocketMessageType.Binary, true, timeout.Token).ConfigureAwait(false);

            int n = 0;
            ValueWebSocketReceiveResult part;
            do
            {
                if (n == MaxFrame) throw new InvalidDataException("数据帧过大。");
                part = await socket.ReceiveAsync(incoming.AsMemory(n), timeout.Token).ConfigureAwait(false);
                if (part.MessageType != WebSocketMessageType.Binary) throw new IOException("手机已断开。");
                n += part.Count;
            } while (!part.EndOfMessage);

            if (n < 32) throw new InvalidDataException("响应不完整。");
            var payload = new byte[n - 28];
            aes.Decrypt(incoming.AsSpan(0, 12), incoming.AsSpan(12, n - 28), incoming.AsSpan(n - 16, 16),
                payload, Encoding.ASCII.GetBytes($"wf1:ios:{sequence}"));
            sequence++;
            int len = BinaryPrimitives.ReadInt32BigEndian(payload);
            if (len < 2 || len > 65536 || len + 4 > payload.Length)
                throw new InvalidDataException("响应头无效。");
            var reply = JsonSerializer.Deserialize<Reply>(payload.AsSpan(4, len), Json)
                ?? throw new InvalidDataException("手机响应为空。");
            if (!reply.Ok) throw new PhoneException(reply.Error is { Length: > 0 and < 160 } s ? s : "手机未允许此操作。");
            return (reply, payload[(4 + len)..]);
        }
        catch (PhoneException) { throw; }
        catch
        {
            socket.Abort();
            throw;
        }
        finally { gate.Release(); }
    }

    public void Dispose()
    {
        aes.Dispose();
        CryptographicOperations.ZeroMemory(incoming);
    }
}

internal static class Pairing
{
    public const int LifetimeSeconds = 120;

    public static async Task Run(IPAddress address, Action<string> showQr,
        Func<string, CancellationToken, Task<bool>> confirm,
        Func<PhoneLink, CancellationToken, Task> connected, CancellationToken stop)
    {
        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions
        {
            ContentRootPath = AppContext.BaseDirectory, Args = []
        });
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(o => o.Listen(address, 0));
        await using var app = builder.Build();
        app.UseWebSockets();
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var route = "/v1/" + Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        var key = RandomNumberGenerator.GetBytes(32);
        int claimed = 0;
        using var expiry = CancellationTokenSource.CreateLinkedTokenSource(stop);
        app.Run(async context =>
        {
            if (!context.WebSockets.IsWebSocketRequest || context.Request.Path.Value != route ||
                expiry.IsCancellationRequested || Interlocked.CompareExchange(ref claimed, 1, 0) != 0)
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            try
            {
                using var socket = await context.WebSockets.AcceptWebSocketAsync();
                using var active = CancellationTokenSource.CreateLinkedTokenSource(expiry.Token, context.RequestAborted);
                using var abort = active.Token.Register(socket.Abort);
                using var link = new PhoneLink(socket, key, active.Token);
                var pin = RandomNumberGenerator.GetInt32(100000, 1000000).ToString();
                await link.Call(new { op = "hello", name = Environment.MachineName, pin }, seconds: 8);
                if (!await confirm(pin, active.Token))
                {
                    await link.Call(new { op = "reject" }, seconds: 2);
                    throw new PhoneException("已拒绝连接，请重新生成配对码。");
                }
                await link.Call(new { op = "approve" }, seconds: 5);
                expiry.CancelAfter(Timeout.Infinite);
                await connected(link, active.Token);
                done.TrySetResult();
            }
            catch (Exception ex) { done.TrySetException(ex); }
        });
        try
        {
            await app.StartAsync(stop);
            var port = new Uri(app.Urls.Single()).Port;
            expiry.CancelAfter(TimeSpan.FromSeconds(LifetimeSeconds));
            showQr($"WFM1|{address}|{port}|{route[4..]}|{Convert.ToHexString(key)}");
            await done.Task.WaitAsync(expiry.Token);
        }
        catch (OperationCanceledException) when (expiry.IsCancellationRequested && !stop.IsCancellationRequested)
        {
            throw new TimeoutException("配对码已过期，请重新生成。");
        }
        finally
        {
            await expiry.CancelAsync();
            CryptographicOperations.ZeroMemory(key);
            using var shutdown = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            await app.StopAsync(shutdown.Token);
        }
    }
}
