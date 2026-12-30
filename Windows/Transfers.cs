using System.IO;
using System.Security.Cryptography;

namespace WirelessFiles;

internal static class Transfers
{
    public static bool ValidName(string? name) =>
        name is { Length: > 0 and <= 180 } && name.Trim() == name && name[0] != '.' &&
        !name.EndsWith('.') && name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
        !name.Any(char.IsControl) && !name.Contains('%') && !name.Contains('#') &&
        !Reserved.Contains(name.Split('.')[0].TrimEnd());

    private static readonly HashSet<string> Reserved = new(
        new[] { "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$" }
            .Concat("123456789¹²³".SelectMany(n => new[] { $"COM{n}", $"LPT{n}" })),
        StringComparer.OrdinalIgnoreCase);

    public static bool IsPhotoName(string? name) => ValidName(name) && Path.GetExtension(name!).ToLowerInvariant()
        is ".jpg" or ".jpeg" or ".heic" or ".heif" or ".png" or ".webp" or ".gif" or ".dng"
        or ".tif" or ".tiff" or ".bmp" or ".avif" or ".jxl" or ".heics";

    private static string Commit(string temp, string directory, string name)
    {
        for (int n = 0; ; n++)
        {
            var file = n == 0 ? name : $"{Path.GetFileNameWithoutExtension(name)} ({n}){Path.GetExtension(name)}";
            var destination = Path.Combine(directory, file);
            try
            {
                File.Move(temp, destination, overwrite: false);
                return file;
            }
            catch (IOException) when (n < 9999 && (File.Exists(destination) || Directory.Exists(destination))) { }
        }
    }

    public static async Task<string> Download(PhoneLink phone, Photo photo, string directory,
        IProgress<double> progress, CancellationToken cancel)
    {
        if (!IsPhotoName(photo.Name)) throw new InvalidDataException("不支持的照片文件名。");
        Directory.CreateDirectory(directory);
        var temp = Path.Combine(directory, $".wf-{Guid.NewGuid():N}.part");
        bool created = false;
        try
        {
            cancel.ThrowIfCancellationRequested();
            var (info, _) = await phone.Call(new { op = "get", id = photo.Id });
            if (info.Size is <= 0 or > PhoneLink.MaxFileSize) throw new InvalidDataException("照片大小超出范围。");
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                65536, FileOptions.Asynchronous | FileOptions.SequentialScan))
            {
                created = true;
                while (output.Position < info.Size)
                {
                    cancel.ThrowIfCancellationRequested();
                    var (_, data) = await phone.Call(new { op = "read", offset = output.Position });
                    if (data.Length != Math.Min(PhoneLink.ChunkSize, info.Size - output.Position))
                        throw new InvalidDataException("收到不完整的照片。");
                    hash.AppendData(data);
                    await output.WriteAsync(data, cancel);
                    progress.Report(100.0 * output.Position / info.Size);
                }
                await output.FlushAsync(cancel);
            }
            var (end, _) = await phone.Call(new { op = "finish" });
            if (!string.Equals(end.Sha256, Convert.ToHexString(hash.GetHashAndReset()), StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("照片校验失败，未保存。");
            cancel.ThrowIfCancellationRequested();
            var result = Commit(temp, directory, photo.Name);
            created = false;
            return result;
        }
        catch
        {
            await Abort(phone);
            throw;
        }
        finally
        {
            if (created) File.Delete(temp);
        }
    }

    public static async Task<string> Upload(PhoneLink phone, string path, IProgress<double> progress,
        CancellationToken cancel)
    {
        var name = Path.GetFileName(path);
        if (!ValidName(name)) throw new InvalidDataException("请缩短文件名，并移除特殊字符。");
        await using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
            65536, FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (input.Length > PhoneLink.MaxFileSize) throw new InvalidDataException("单个文件不能超过 2 GiB。");
        try
        {
            cancel.ThrowIfCancellationRequested();
            await phone.Call(new { op = "put", name, size = input.Length });
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var chunk = new byte[PhoneLink.ChunkSize];
            while (input.Position < input.Length)
            {
                long offset = input.Position;
                int length = (int)Math.Min(chunk.Length, input.Length - offset);
                await input.ReadExactlyAsync(chunk.AsMemory(0, length), cancel);
                hash.AppendData(chunk, 0, length);
                await phone.Call(new { op = "write", offset }, chunk.AsMemory(0, length));
                progress.Report(input.Position * 100.0 / input.Length);
                cancel.ThrowIfCancellationRequested();
            }
            await phone.Call(new { op = "commit", sha256 = Convert.ToHexString(hash.GetHashAndReset()) });
            return name;
        }
        catch
        {
            await Abort(phone);
            throw;
        }
    }

    private static async Task Abort(PhoneLink phone)
    {
        try { await phone.Call(new { op = "abort" }, seconds: 3); }
        catch (Exception) { /* The original failure takes priority if the peer disconnected. */ }
    }
}
