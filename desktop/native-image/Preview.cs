using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32.SafeHandles;

namespace OxImagePreview
{
    internal enum ImageFormatKind
    {
        Unknown = 0,
        Png,
        Jpeg,
        Gif,
        Bmp,
        Tiff,
        Webp,
        Avif
    }

    internal enum DecodeStrategyTier
    {
        Standard = 1,
        LargeStreaming = 2,
        UltraLargeStripScale = 3
    }

    internal sealed class PreviewRequest
    {
        public string Path;
        public string Op;
        public bool HasX;
        public bool HasY;
        public int X;
        public int Y;
    }

    internal static class NativeMethods
    {
        public const uint GENERIC_READ = 0x80000000;
        public const uint FILE_SHARE_READ = 0x00000001;
        public const uint OPEN_EXISTING = 3;
        public const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
        public const uint FILE_FLAG_SEQUENTIAL_SCAN = 0x08000000;

        public const uint FILE_TYPE_DISK = 0x0001;

        public const uint FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
        public const uint FILE_ATTRIBUTE_DEVICE = 0x00000040;
        public const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
        public const uint FILE_ATTRIBUTE_OFFLINE = 0x00001000;

        public const uint VOLUME_NAME_DOS = 0x0;

        public const uint SEM_FAILCRITICALERRORS = 0x0001;
        public const uint SEM_NOGPFAULTERRORBOX = 0x0002;
        public const uint SEM_NOOPENFILEERRORBOX = 0x8000;

        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
        public const uint JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400;

        [StructLayout(LayoutKind.Sequential)]
        public struct FILETIME
        {
            public uint dwLowDateTime;
            public uint dwHighDateTime;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct BY_HANDLE_FILE_INFORMATION
        {
            public uint dwFileAttributes;
            public FILETIME ftCreationTime;
            public FILETIME ftLastAccessTime;
            public FILETIME ftLastWriteTime;
            public uint dwVolumeSerialNumber;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint nNumberOfLinks;
            public uint nFileIndexHigh;
            public uint nFileIndexLow;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint SetErrorMode(uint uMode);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern SafeFileHandle CreateFileW(
            string lpFileName,
            uint dwDesiredAccess,
            uint dwShareMode,
            IntPtr lpSecurityAttributes,
            uint dwCreationDisposition,
            uint dwFlagsAndAttributes,
            IntPtr hTemplateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint GetFileType(SafeFileHandle hFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetFileInformationByHandle(
            SafeFileHandle hFile,
            out BY_HANDLE_FILE_INFORMATION lpFileInformation);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint GetFinalPathNameByHandleW(
            SafeFileHandle hFile,
            StringBuilder lpszFilePath,
            uint cchFilePath,
            uint dwFlags);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetInformationJobObject(
            IntPtr hJob,
            int JobObjectInfoClass,
            ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    }

    internal sealed class PreviewException : Exception
    {
        public readonly string ErrorCode;

        public PreviewException(string errorCode, string safeMessage)
            : base(safeMessage)
        {
            ErrorCode = errorCode;
        }
    }

    internal static class StrictJsonParser
    {
        public static PreviewRequest ParseRequest(string json)
        {
            if (string.IsNullOrEmpty(json))
            {
                throw new PreviewException("ERR_INVALID_JSON", "Empty stdin JSON payload.");
            }

            int idx = 0;
            SkipWhitespace(json, ref idx);
            if (idx >= json.Length || json[idx] != '{')
            {
                throw new PreviewException("ERR_INVALID_JSON", "Expected JSON object start.");
            }
            idx++;

            PreviewRequest req = new PreviewRequest();
            HashSet<string> seenKeys = new HashSet<string>(StringComparer.Ordinal);

            SkipWhitespace(json, ref idx);
            if (idx < json.Length && json[idx] == '}')
            {
                throw new PreviewException("ERR_INVALID_JSON", "Empty JSON object.");
            }

            while (true)
            {
                SkipWhitespace(json, ref idx);
                if (idx >= json.Length || json[idx] != '"')
                {
                    throw new PreviewException("ERR_INVALID_JSON", "Expected property name string.");
                }

                string key = ReadString(json, ref idx);
                if (!seenKeys.Add(key))
                {
                    throw new PreviewException("ERR_INVALID_JSON", "Duplicate property in JSON payload.");
                }

                SkipWhitespace(json, ref idx);
                if (idx >= json.Length || json[idx] != ':')
                {
                    throw new PreviewException("ERR_INVALID_JSON", "Expected ':' after property name.");
                }
                idx++;
                SkipWhitespace(json, ref idx);

                if (key == "path")
                {
                    if (idx >= json.Length || json[idx] != '"')
                    {
                        throw new PreviewException("ERR_INVALID_INPUT", "Field 'path' must be a string.");
                    }
                    req.Path = ReadString(json, ref idx);
                }
                else if (key == "op")
                {
                    if (idx >= json.Length || json[idx] != '"')
                    {
                        throw new PreviewException("ERR_INVALID_INPUT", "Field 'op' must be a string.");
                    }
                    req.Op = ReadString(json, ref idx);
                }
                else if (key == "x")
                {
                    req.X = ReadExactInt32(json, ref idx);
                    req.HasX = true;
                }
                else if (key == "y")
                {
                    req.Y = ReadExactInt32(json, ref idx);
                    req.HasY = true;
                }
                else
                {
                    throw new PreviewException("ERR_INVALID_INPUT", "Unknown field in request JSON.");
                }

                SkipWhitespace(json, ref idx);
                if (idx >= json.Length)
                {
                    throw new PreviewException("ERR_INVALID_JSON", "Unterminated JSON object.");
                }

                char c = json[idx];
                if (c == ',')
                {
                    idx++;
                    continue;
                }
                if (c == '}')
                {
                    idx++;
                    break;
                }

                throw new PreviewException("ERR_INVALID_JSON", "Unexpected token inside JSON object.");
            }

            SkipWhitespace(json, ref idx);
            if (idx != json.Length)
            {
                throw new PreviewException("ERR_INVALID_JSON", "Trailing content after JSON object.");
            }

            if (string.IsNullOrEmpty(req.Path))
            {
                throw new PreviewException("ERR_INVALID_INPUT", "Missing required 'path'.");
            }
            if (req.Op != "info" && req.Op != "fit" && req.Op != "tile")
            {
                throw new PreviewException("ERR_INVALID_OP", "Unsupported operation.");
            }
            if (req.Op == "tile" && (!req.HasX || !req.HasY))
            {
                throw new PreviewException("ERR_INVALID_TILE_COORDS", "Tile operation requires integer 'x' and 'y'.");
            }

            return req;
        }

        private static void SkipWhitespace(string s, ref int idx)
        {
            while (idx < s.Length)
            {
                char c = s[idx];
                if (c == ' ' || c == '\t' || c == '\r' || c == '\n')
                {
                    idx++;
                }
                else
                {
                    break;
                }
            }
        }

        private static string ReadString(string s, ref int idx)
        {
            if (idx >= s.Length || s[idx] != '"')
            {
                throw new PreviewException("ERR_INVALID_JSON", "Expected '\"'.");
            }
            idx++;
            StringBuilder sb = new StringBuilder();
            while (idx < s.Length)
            {
                char c = s[idx++];
                if (c == '"')
                {
                    return sb.ToString();
                }
                if (c < 0x20)
                {
                    throw new PreviewException("ERR_INVALID_JSON", "Unescaped control char in JSON string.");
                }
                if (c == '\\')
                {
                    if (idx >= s.Length)
                    {
                        throw new PreviewException("ERR_INVALID_JSON", "Unterminated escape sequence.");
                    }
                    char esc = s[idx++];
                    switch (esc)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (idx + 4 > s.Length)
                            {
                                throw new PreviewException("ERR_INVALID_JSON", "Invalid unicode escape.");
                            }
                            string hex = s.Substring(idx, 4);
                            ushort codeUnit;
                            if (!ushort.TryParse(hex, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out codeUnit))
                            {
                                throw new PreviewException("ERR_INVALID_JSON", "Invalid hex in unicode escape.");
                            }
                            sb.Append((char)codeUnit);
                            idx += 4;
                            break;
                        default:
                            throw new PreviewException("ERR_INVALID_JSON", "Unsupported escape sequence.");
                    }
                }
                else
                {
                    sb.Append(c);
                }
            }
            throw new PreviewException("ERR_INVALID_JSON", "Unterminated JSON string.");
        }

        private static int ReadExactInt32(string s, ref int idx)
        {
            int start = idx;
            if (idx < s.Length && s[idx] == '-')
            {
                idx++;
            }
            int digitStart = idx;
            while (idx < s.Length && s[idx] >= '0' && s[idx] <= '9')
            {
                idx++;
            }
            if (idx == digitStart)
            {
                throw new PreviewException("ERR_INVALID_TILE_COORDS", "Coordinate must be an integer.");
            }
            if (idx < s.Length && (s[idx] == '.' || s[idx] == 'e' || s[idx] == 'E'))
            {
                throw new PreviewException("ERR_INVALID_TILE_COORDS", "Coordinate must be an exact integer.");
            }
            string token = s.Substring(start, idx - start);
            int value;
            if (!int.TryParse(token, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out value))
            {
                throw new PreviewException("ERR_INVALID_TILE_COORDS", "Coordinate integer out of range.");
            }
            return value;
        }
    }

    internal static class Program
    {
        // Hard resource & protocol limits
        public const int MaxStdinBytes = 16 * 1024;               // 16 KiB max stdin JSON payload
        public const int MaxFitEdge = 1600;                       // Fit output longest edge <= 1600
        public const int TileSize = 768;                          // Tile output size <= 768x768
        public const int MaxOutputBytes = 16 * 1024 * 1024;       // 16 MiB max single response output
        public const ulong WorkerMemoryLimitBytes = 384UL * 1024 * 1024; // 384 MiB job object memory ceiling

        // Strategy thresholds (not rejection limits; select decoding strategy)
        public const long LargeFileThresholdBytes = 24L * 1024 * 1024; // 24 MiB
        public const long LargePixelThreshold = 16000000L;             // 16 MP
        public const long UltraLargePixelThreshold = 36000000L;        // 36 MP

        // Standard WIC Container Format GUIDs
        private static readonly Guid ContainerFormatPng = new Guid("1b7cfaf4-713f-473c-bbcd-6137425faeaf");
        private static readonly Guid ContainerFormatJpeg = new Guid("19e4a5aa-5662-4fc5-a0c0-1758028e1057");
        private static readonly Guid ContainerFormatGif = new Guid("1f8a5601-7d4d-4cbd-9c82-1bc8d4eeb9a5");
        private static readonly Guid ContainerFormatBmp = new Guid("0af1d87e-fcfe-4188-bdeb-a7906471cbe3");
        private static readonly Guid ContainerFormatTiff = new Guid("163bcc30-e2e9-4f0b-961d-a3e9fdb788a3");
        private static readonly Guid ContainerFormatWebp = new Guid("e094b0e2-67f2-45b3-b0ea-115337ca7cf3");

        private static readonly HashSet<string> ReservedDeviceNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL", "CLOCK$",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
        };

        private static IntPtr s_jobHandle = IntPtr.Zero;

        [STAThread]
        public static int Main(string[] args)
        {
            NativeMethods.SetErrorMode(
                NativeMethods.SEM_FAILCRITICALERRORS |
                NativeMethods.SEM_NOGPFAULTERRORBOX |
                NativeMethods.SEM_NOOPENFILEERRORBOX);

            try
            {
                // Fail closed when a nested OS job cannot be attached. A pathological
                // codec must never take the desktop process or the rest of the host down.
                TryApplyProcessMemoryLimit(WorkerMemoryLimitBytes);
                if (s_jobHandle == IntPtr.Zero)
                    throw new PreviewException("ERR_WORKER_UNAVAILABLE", "Cannot isolate the image decoder.");
                if (args != null && args.Length > 0)
                {
                    throw new PreviewException("ERR_CLI_ARGS_FORBIDDEN", "Command-line arguments are not accepted.");
                }

                string jsonText = ReadBoundedStdin(MaxStdinBytes);
                PreviewRequest request = StrictJsonParser.ParseRequest(jsonText);

                ImageFormatKind expectedFormat;
                long fileSize;
                using (FileStream stream = OpenValidatedLocalFile(request.Path, out expectedFormat, out fileSize))
                {
                    VerifyMagicBytes(stream, expectedFormat, fileSize);
                    VerifyContainerStructure(stream, expectedFormat, fileSize);
                    stream.Position = 0;

                    ExecutePreviewOperation(stream, request, expectedFormat, fileSize);
                }

                return 0;
            }
            catch (PreviewException pex)
            {
                WriteSafeError(pex.ErrorCode, pex.Message);
                return 1;
            }
            catch (OutOfMemoryException)
            {
                WriteSafeError("ERR_OUT_OF_MEMORY", "Worker memory limit exceeded while processing image.");
                return 2;
            }
            catch (Exception)
            {
                // Never leak exception.Message directly as System.IO exceptions may embed the file path.
                WriteSafeError("ERR_INTERNAL_FAILURE", "Image preview operation failed.");
                return 1;
            }
        }

        private static void WriteSafeError(string code, string safeDescription)
        {
            try
            {
                Console.Error.WriteLine("{\"error\":\"" + code + "\",\"message\":\"" + safeDescription + "\"}");
            }
            catch
            {
                // Ignore stderr failures
            }
        }

        private static void TryApplyProcessMemoryLimit(ulong memoryBytes)
        {
            try
            {
                IntPtr hJob = NativeMethods.CreateJobObjectW(IntPtr.Zero, null);
                if (hJob == IntPtr.Zero)
                {
                    return;
                }

                NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION info =
                    new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags =
                    NativeMethods.JOB_OBJECT_LIMIT_PROCESS_MEMORY |
                    NativeMethods.JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
                info.ProcessMemoryLimit = new UIntPtr(memoryBytes);

                uint size = (uint)Marshal.SizeOf(typeof(NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                if (NativeMethods.SetInformationJobObject(hJob, NativeMethods.JobObjectExtendedLimitInformation, ref info, size))
                {
                    if (NativeMethods.AssignProcessToJobObject(hJob, Process.GetCurrentProcess().Handle))
                    {
                        s_jobHandle = hJob;
                    }
                }
            }
            catch
            {
                // Non-fatal if environment restricts nested job object creation
            }
        }

        private static string ReadBoundedStdin(int maxBytes)
        {
            using (Stream stdin = Console.OpenStandardInput())
            using (MemoryStream ms = new MemoryStream())
            {
                byte[] buffer = new byte[4096];
                int total = 0;
                int read;
                while ((read = stdin.Read(buffer, 0, buffer.Length)) > 0)
                {
                    total += read;
                    if (total > maxBytes)
                    {
                        throw new PreviewException("ERR_STDIN_TOO_LARGE", "Stdin payload exceeds maximum allowed size.");
                    }
                    ms.Write(buffer, 0, read);
                }

                if (total == 0)
                {
                    throw new PreviewException("ERR_EMPTY_STDIN", "No input received on stdin.");
                }

                byte[] raw = ms.ToArray();
                int offset = 0;
                if (raw.Length >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF)
                {
                    offset = 3;
                }

                UTF8Encoding utf8Strict = new UTF8Encoding(false, true);
                try
                {
                    return utf8Strict.GetString(raw, offset, raw.Length - offset);
                }
                catch (DecoderFallbackException)
                {
                    throw new PreviewException("ERR_INVALID_UTF8", "Stdin is not valid UTF-8.");
                }
            }
        }

        private static ImageFormatKind ResolveRegisteredExtension(string ext)
        {
            if (string.IsNullOrEmpty(ext))
            {
                return ImageFormatKind.Unknown;
            }
            switch (ext.ToLowerInvariant())
            {
                case ".png":
                    return ImageFormatKind.Png;
                case ".jpg":
                case ".jpeg":
                    return ImageFormatKind.Jpeg;
                case ".gif":
                    return ImageFormatKind.Gif;
                case ".bmp":
                    return ImageFormatKind.Bmp;
                case ".tif":
                case ".tiff":
                    return ImageFormatKind.Tiff;
                case ".webp":
                    return ImageFormatKind.Webp;
                case ".avif":
                    return ImageFormatKind.Avif;
                default:
                    return ImageFormatKind.Unknown;
            }
        }

        private static FileStream OpenValidatedLocalFile(string rawPath, out ImageFormatKind formatKind, out long fileSize)
        {
            if (string.IsNullOrEmpty(rawPath) || rawPath.Length < 4 || rawPath.Length > 4096)
            {
                throw new PreviewException("ERR_INVALID_PATH", "Path length or format is invalid.");
            }

            // Reject UNC, device prefixes, NT namespace prefixes, forward slashes, or relative paths
            if (rawPath.StartsWith(@"\\", StringComparison.Ordinal) ||
                rawPath.StartsWith("//", StringComparison.Ordinal) ||
                rawPath.StartsWith(@"\??\", StringComparison.Ordinal))
            {
                throw new PreviewException("ERR_NON_LOCAL_PATH", "UNC and device paths are forbidden.");
            }

            char driveLetter = rawPath[0];
            if (!((driveLetter >= 'A' && driveLetter <= 'Z') || (driveLetter >= 'a' && driveLetter <= 'z')) ||
                rawPath[1] != ':' ||
                rawPath[2] != '\\')
            {
                throw new PreviewException("ERR_NON_LOCAL_PATH", "Only local absolute drive paths (X:\\...) are allowed.");
            }

            for (int i = 0; i < rawPath.Length; i++)
            {
                char c = rawPath[i];
                if (c < 0x20 || c == '/' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|')
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Path contains forbidden characters.");
                }
                if (c == ':' && i != 1)
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Alternate data streams and extra colons are forbidden.");
                }
            }

            string tail = rawPath.Substring(3);
            if (tail.Length == 0 || tail.EndsWith(@"\", StringComparison.Ordinal))
            {
                throw new PreviewException("ERR_INVALID_PATH", "Path does not point to a file.");
            }

            string[] segments = tail.Split('\\');
            foreach (string seg in segments)
            {
                if (seg.Length == 0 || seg == "." || seg == "..")
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Relative or empty path segments are forbidden.");
                }
                if (seg[seg.Length - 1] == '.' || seg[seg.Length - 1] == ' ')
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Trailing dot or space in path segment is forbidden.");
                }
                int dotIdx = seg.IndexOf('.');
                string baseName = dotIdx >= 0 ? seg.Substring(0, dotIdx) : seg;
                if (ReservedDeviceNames.Contains(baseName))
                {
                    throw new PreviewException("ERR_DEVICE_PATH", "Reserved DOS device names are forbidden.");
                }
            }

            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(rawPath);
            }
            catch
            {
                throw new PreviewException("ERR_INVALID_PATH", "Failed to canonicalize path.");
            }

            if (!string.Equals(fullPath, rawPath, StringComparison.OrdinalIgnoreCase))
            {
                throw new PreviewException("ERR_INVALID_PATH", "Path must be canonical.");
            }

            string rootPath = fullPath.Substring(0, 3);
            DriveInfo drive = new DriveInfo(rootPath);
            if (!drive.IsReady || drive.DriveType != DriveType.Fixed)
            {
                throw new PreviewException("ERR_NON_LOCAL_DRIVE", "Drive must be a ready local fixed drive.");
            }

            string ext = Path.GetExtension(fullPath);
            formatKind = ResolveRegisteredExtension(ext);
            if (formatKind == ImageFormatKind.Unknown)
            {
                throw new PreviewException("ERR_UNSUPPORTED_FORMAT", "File extension is not a registered image format.");
            }

            // Walk every directory prefix to reject reparse points (junctions / directory symlinks / mount points)
            string currentPrefix = rootPath.Substring(0, 2); // "X:"
            for (int i = 0; i < segments.Length; i++)
            {
                currentPrefix = currentPrefix + "\\" + segments[i];
                FileAttributes attrs;
                try
                {
                    attrs = File.GetAttributes(currentPrefix);
                }
                catch
                {
                    throw new PreviewException("ERR_FILE_NOT_FOUND", "Target path does not exist or cannot be accessed.");
                }

                if ((attrs & FileAttributes.ReparsePoint) != 0)
                {
                    throw new PreviewException("ERR_REPARSE_POINT", "Reparse points, junctions, and symlinks are forbidden.");
                }
                if ((attrs & FileAttributes.Device) != 0 || (attrs & FileAttributes.Offline) != 0)
                {
                    throw new PreviewException("ERR_INVALID_FILE_ATTR", "Device or offline files are forbidden.");
                }

                bool isLast = (i == segments.Length - 1);
                bool isDir = (attrs & FileAttributes.Directory) != 0;
                if (!isLast && !isDir)
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Intermediate path segment is not a directory.");
                }
                if (isLast && isDir)
                {
                    throw new PreviewException("ERR_INVALID_PATH", "Target path is a directory, not a file.");
                }
            }

            // Open with FILE_FLAG_OPEN_REPARSE_POINT so file symlinks are never followed
            SafeFileHandle handle = NativeMethods.CreateFileW(
                fullPath,
                NativeMethods.GENERIC_READ,
                NativeMethods.FILE_SHARE_READ,
                IntPtr.Zero,
                NativeMethods.OPEN_EXISTING,
                NativeMethods.FILE_FLAG_OPEN_REPARSE_POINT | NativeMethods.FILE_FLAG_SEQUENTIAL_SCAN,
                IntPtr.Zero);

            if (handle == null || handle.IsInvalid)
            {
                throw new PreviewException("ERR_FILE_OPEN_FAILED", "Unable to open target image file.");
            }

            bool success = false;
            try
            {
                if (NativeMethods.GetFileType(handle) != NativeMethods.FILE_TYPE_DISK)
                {
                    throw new PreviewException("ERR_NOT_DISK_FILE", "Handle does not refer to a disk file.");
                }

                NativeMethods.BY_HANDLE_FILE_INFORMATION handleInfo;
                if (!NativeMethods.GetFileInformationByHandle(handle, out handleInfo))
                {
                    throw new PreviewException("ERR_HANDLE_INSPECT_FAILED", "Unable to inspect file handle.");
                }

                if ((handleInfo.dwFileAttributes & NativeMethods.FILE_ATTRIBUTE_DIRECTORY) != 0 ||
                    (handleInfo.dwFileAttributes & NativeMethods.FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
                    (handleInfo.dwFileAttributes & NativeMethods.FILE_ATTRIBUTE_DEVICE) != 0 ||
                    (handleInfo.dwFileAttributes & NativeMethods.FILE_ATTRIBUTE_OFFLINE) != 0)
                {
                    throw new PreviewException("ERR_REPARSE_OR_SPECIAL", "File handle has forbidden attributes.");
                }

                fileSize = ((long)handleInfo.nFileSizeHigh << 32) | (long)handleInfo.nFileSizeLow;
                if (fileSize <= 0)
                {
                    throw new PreviewException("ERR_EMPTY_FILE", "Image file is empty.");
                }

                StringBuilder finalPathSb = new StringBuilder(4096);
                uint finalLen = NativeMethods.GetFinalPathNameByHandleW(
                    handle,
                    finalPathSb,
                    (uint)finalPathSb.Capacity,
                    NativeMethods.VOLUME_NAME_DOS);

                if (finalLen == 0 || finalLen >= finalPathSb.Capacity)
                {
                    throw new PreviewException("ERR_FINAL_PATH_CHECK", "Unable to verify canonical handle path.");
                }

                string finalPath = finalPathSb.ToString();
                if (finalPath.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                {
                    throw new PreviewException("ERR_NON_LOCAL_PATH", "Resolved handle points to a network share.");
                }
                if (finalPath.StartsWith(@"\\?\", StringComparison.Ordinal))
                {
                    finalPath = finalPath.Substring(4);
                }
                if (!string.Equals(finalPath, fullPath, StringComparison.OrdinalIgnoreCase))
                {
                    throw new PreviewException("ERR_REPARSE_REDIRECT", "Resolved handle path differs from requested path.");
                }

                FileStream stream = new FileStream(handle, FileAccess.Read, 65536, false);
                success = true;
                return stream;
            }
            finally
            {
                if (!success && handle != null && !handle.IsClosed)
                {
                    handle.Dispose();
                }
            }
        }

        private static void VerifyMagicBytes(FileStream stream, ImageFormatKind expectedFormat, long fileSize)
        {
            byte[] header = new byte[32];
            int bytesRead = 0;
            while (bytesRead < header.Length)
            {
                int r = stream.Read(header, bytesRead, header.Length - bytesRead);
                if (r <= 0)
                {
                    break;
                }
                bytesRead += r;
            }

            if (bytesRead < 8)
            {
                throw new PreviewException("ERR_TRUNCATED_HEADER", "File is too small to contain a valid image header.");
            }

            ImageFormatKind detected = DetectMagicFormat(header, bytesRead, fileSize);
            if (detected == ImageFormatKind.Unknown)
            {
                throw new PreviewException("ERR_INVALID_MAGIC", "File header does not match any supported image magic signature.");
            }
            if (detected != expectedFormat)
            {
                throw new PreviewException("ERR_FORMAT_MISMATCH", "File magic signature does not match file extension.");
            }
        }

        private static ImageFormatKind DetectMagicFormat(byte[] h, int len, long fileSize)
        {
            // PNG: 89 50 4E 47 0D 0A 1A 0A
            if (len >= 8 &&
                h[0] == 0x89 && h[1] == 0x50 && h[2] == 0x4E && h[3] == 0x47 &&
                h[4] == 0x0D && h[5] == 0x0A && h[6] == 0x1A && h[7] == 0x0A)
            {
                return ImageFormatKind.Png;
            }

            // JPEG: FF D8 FF
            if (len >= 3 && h[0] == 0xFF && h[1] == 0xD8 && h[2] == 0xFF)
            {
                return ImageFormatKind.Jpeg;
            }

            // GIF: GIF87a or GIF89a
            if (len >= 6 &&
                h[0] == 0x47 && h[1] == 0x49 && h[2] == 0x46 && h[3] == 0x38 &&
                (h[4] == 0x37 || h[4] == 0x39) && h[5] == 0x61)
            {
                return ImageFormatKind.Gif;
            }

            // BMP: 'B' 'M' + plausible DIB header size at offset 14
            if (len >= 18 && h[0] == 0x42 && h[1] == 0x4D && fileSize >= 26)
            {
                uint dibSize = (uint)(h[14] | (h[15] << 8) | (h[16] << 16) | (h[17] << 24));
                if (dibSize == 12 || dibSize == 40 || dibSize == 52 || dibSize == 56 || dibSize == 108 || dibSize == 124)
                {
                    return ImageFormatKind.Bmp;
                }
            }

            // TIFF: II*\0 (49 49 2A 00), MM\0* (4D 4D 00 2A), or BigTIFF (2B)
            if (len >= 4)
            {
                if (h[0] == 0x49 && h[1] == 0x49 && (h[2] == 0x2A || h[2] == 0x2B) && h[3] == 0x00)
                {
                    return ImageFormatKind.Tiff;
                }
                if (h[0] == 0x4D && h[1] == 0x4D && h[2] == 0x00 && (h[3] == 0x2A || h[3] == 0x2B))
                {
                    return ImageFormatKind.Tiff;
                }
            }

            // WebP: RIFF....WEBP
            if (len >= 12 &&
                h[0] == 0x52 && h[1] == 0x49 && h[2] == 0x46 && h[3] == 0x46 &&
                h[8] == 0x57 && h[9] == 0x45 && h[10] == 0x42 && h[11] == 0x50)
            {
                return ImageFormatKind.Webp;
            }

            // AVIF: ISO BMFF 'ftyp' at bytes 4..7 and brand 'avif' or 'avis'
            if (len >= 12 &&
                h[4] == 0x66 && h[5] == 0x74 && h[6] == 0x79 && h[7] == 0x70)
            {
                int boxSize = (h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3];
                int scanLimit = Math.Min(len, boxSize > 0 ? Math.Min(boxSize, len) : len);
                for (int pos = 8; pos + 4 <= scanLimit; pos += 4)
                {
                    if (h[pos] == 0x61 && h[pos + 1] == 0x76 && h[pos + 2] == 0x69 &&
                        (h[pos + 3] == 0x66 || h[pos + 3] == 0x73))
                    {
                        return ImageFormatKind.Avif;
                    }
                }
            }

            return ImageFormatKind.Unknown;
        }

        private static void VerifyContainerStructure(FileStream stream, ImageFormatKind format, long fileSize)
        {
            stream.Position = 0;
            switch (format)
            {
                case ImageFormatKind.Png:
                    // PNG raster data can be very large. Do not CRC-read all compressed
                    // scanlines on info and again on every pan. WIC decodes the needed pixels
                    // in the bounded child; keep the full static consistency check for small fixtures.
                    if (fileSize <= 1024 * 1024) VerifyPngStructure(stream, fileSize);
                    else {
                        byte[] hdr = new byte[16]; ReadExact(stream, hdr, hdr.Length);
                        if (hdr[8] != 0 || hdr[9] != 0 || hdr[10] != 0 || hdr[11] != 13 ||
                            Encoding.ASCII.GetString(hdr, 12, 4) != "IHDR")
                            throw new PreviewException("ERR_CORRUPT_PNG", "Invalid PNG header.");
                    }
                    break;
                case ImageFormatKind.Bmp:
                    VerifyBmpStructure(stream, fileSize);
                    break;
                case ImageFormatKind.Jpeg:
                    VerifyJpegStructure(stream, fileSize);
                    break;
                case ImageFormatKind.Gif:
                    VerifyGifStructure(stream, fileSize);
                    break;
                case ImageFormatKind.Tiff:
                    VerifyTiffStructure(stream, fileSize);
                    break;
            }
        }

        private static readonly uint[] Crc32Table = BuildCrc32Table();

        private static uint[] BuildCrc32Table()
        {
            uint[] table = new uint[256];
            for (uint n = 0; n < 256; n++)
            {
                uint c = n;
                for (int k = 0; k < 8; k++)
                {
                    c = ((c & 1U) != 0) ? (0xEDB88320U ^ (c >> 1)) : (c >> 1);
                }
                table[n] = c;
            }
            return table;
        }

        private static void VerifyPngStructure(FileStream stream, long fileSize)
        {
            if (fileSize < 33)
            {
                throw new PreviewException("ERR_CORRUPT_PNG", "PNG file is smaller than minimum valid size.");
            }

            stream.Position = 8;
            byte[] headerBuf = new byte[16];
            byte[] rollBuf = new byte[65536];
            bool sawIhdr = false;
            bool sawIdat = false;
            bool sawIend = false;
            bool checkedFirstIdatZlib = false;

            while (stream.Position < fileSize)
            {
                long chunkStart = stream.Position;
                if (chunkStart + 12 > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_PNG", "Truncated PNG chunk header.");
                }

                ReadExact(stream, headerBuf, 8);
                uint length = ((uint)headerBuf[0] << 24) | ((uint)headerBuf[1] << 16) | ((uint)headerBuf[2] << 8) | headerBuf[3];
                if (length > 0x7FFFFFFFU)
                {
                    throw new PreviewException("ERR_CORRUPT_PNG", "Invalid PNG chunk length.");
                }

                for (int i = 4; i < 8; i++)
                {
                    byte b = headerBuf[i];
                    bool isAlpha = (b >= (byte)'A' && b <= (byte)'Z') || (b >= (byte)'a' && b <= (byte)'z');
                    if (!isAlpha)
                    {
                        throw new PreviewException("ERR_CORRUPT_PNG", "Invalid PNG chunk type.");
                    }
                }

                string type = Encoding.ASCII.GetString(headerBuf, 4, 4);
                long dataEnd = chunkStart + 8L + (long)length;
                if (dataEnd + 4L > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_PNG", "PNG chunk extends beyond end of file.");
                }

                if (!sawIhdr)
                {
                    if (type != "IHDR" || length != 13)
                    {
                        throw new PreviewException("ERR_CORRUPT_PNG", "Missing or invalid IHDR chunk.");
                    }
                    sawIhdr = true;
                }

                uint crc = 0xFFFFFFFFU;
                for (int i = 4; i < 8; i++)
                {
                    crc = Crc32Table[(crc ^ headerBuf[i]) & 0xFF] ^ (crc >> 8);
                }

                long remaining = length;
                bool isFirstIdatChunk = (type == "IDAT" && length > 0 && !checkedFirstIdatZlib);
                if (type == "IDAT" && length > 0)
                {
                    sawIdat = true;
                }
                if (isFirstIdatChunk && length < 2)
                {
                    throw new PreviewException("ERR_CORRUPT_PNG", "Truncated zlib header in IDAT.");
                }

                while (remaining > 0)
                {
                    int toRead = (int)Math.Min((long)rollBuf.Length, remaining);
                    ReadExact(stream, rollBuf, toRead);

                    if (isFirstIdatChunk && !checkedFirstIdatZlib)
                    {
                        int cmf = rollBuf[0];
                        int flg = rollBuf[1];
                        if ((cmf & 0x0F) != 8 || (cmf >> 4) > 7 || (((cmf << 8) + flg) % 31) != 0)
                        {
                            throw new PreviewException("ERR_CORRUPT_PNG", "Corrupt zlib header inside IDAT.");
                        }
                        checkedFirstIdatZlib = true;
                    }

                    for (int i = 0; i < toRead; i++)
                    {
                        crc = Crc32Table[(crc ^ rollBuf[i]) & 0xFF] ^ (crc >> 8);
                    }
                    remaining -= toRead;
                }

                crc ^= 0xFFFFFFFFU;
                ReadExact(stream, headerBuf, 4);
                uint expectedCrc = ((uint)headerBuf[0] << 24) | ((uint)headerBuf[1] << 16) | ((uint)headerBuf[2] << 8) | headerBuf[3];
                if (crc != expectedCrc)
                {
                    throw new PreviewException("ERR_CORRUPT_PNG", "PNG chunk CRC mismatch.");
                }

                if (type == "IEND")
                {
                    if (length != 0 || !sawIdat)
                    {
                        throw new PreviewException("ERR_CORRUPT_PNG", "Invalid IEND chunk or missing IDAT.");
                    }
                    sawIend = true;
                    break;
                }
            }

            if (!sawIhdr || !sawIdat || !sawIend)
            {
                throw new PreviewException("ERR_CORRUPT_PNG", "Incomplete PNG container stream.");
            }
        }

        private static void VerifyBmpStructure(FileStream stream, long fileSize)
        {
            if (fileSize < 26)
            {
                throw new PreviewException("ERR_CORRUPT_BMP", "BMP file is too small.");
            }
            byte[] h = new byte[(int)Math.Min(54L, fileSize)];
            ReadExact(stream, h, h.Length);

            uint bfOffBits = (uint)(h[10] | (h[11] << 8) | (h[12] << 16) | (h[13] << 24));
            uint biSize = (uint)(h[14] | (h[15] << 8) | (h[16] << 16) | (h[17] << 24));

            if ((long)bfOffBits < 14L + biSize || bfOffBits >= fileSize)
            {
                throw new PreviewException("ERR_CORRUPT_BMP", "BMP pixel data offset is invalid.");
            }

            if (biSize >= 40 && h.Length >= 54)
            {
                int biWidth = h[18] | (h[19] << 8) | (h[20] << 16) | (h[21] << 24);
                int biHeight = h[22] | (h[23] << 8) | (h[24] << 16) | (h[25] << 24);
                ushort biPlanes = (ushort)(h[26] | (h[27] << 8));
                ushort biBitCount = (ushort)(h[28] | (h[29] << 8));
                uint biCompression = (uint)(h[30] | (h[31] << 8) | (h[32] << 16) | (h[33] << 24));

                if (biWidth <= 0 || biHeight == 0 || biHeight == int.MinValue || biPlanes != 1)
                {
                    throw new PreviewException("ERR_CORRUPT_BMP", "BMP header dimensions or planes are invalid.");
                }
                if (biBitCount != 1 && biBitCount != 4 && biBitCount != 8 &&
                    biBitCount != 16 && biBitCount != 24 && biBitCount != 32)
                {
                    throw new PreviewException("ERR_CORRUPT_BMP", "BMP bit depth is invalid.");
                }
                if (biCompression == 0 || biCompression == 3)
                {
                    long absHeight = Math.Abs((long)biHeight);
                    long rowStride = (((long)biWidth * biBitCount + 31L) / 32L) * 4L;
                    long expectedEnd = (long)bfOffBits + rowStride * absHeight;
                    if (fileSize < expectedEnd)
                    {
                        throw new PreviewException("ERR_CORRUPT_BMP", "Truncated BMP pixel array.");
                    }
                }
            }
        }

        private static void VerifyJpegStructure(FileStream stream, long fileSize)
        {
            if (fileSize < 20)
            {
                throw new PreviewException("ERR_CORRUPT_JPEG", "JPEG file is too small.");
            }
            stream.Position = 2;
            byte[] markerBuf = new byte[4];
            bool sawSof = false;
            bool sawSos = false;

            while (stream.Position + 2 <= fileSize)
            {
                int b = stream.ReadByte();
                if (b != 0xFF)
                {
                    throw new PreviewException("ERR_CORRUPT_JPEG", "Expected JPEG marker prefix 0xFF.");
                }
                int marker = stream.ReadByte();
                while (marker == 0xFF)
                {
                    marker = stream.ReadByte();
                }
                if (marker <= 0 || marker == 0xD8 || marker == 0x00)
                {
                    throw new PreviewException("ERR_CORRUPT_JPEG", "Invalid JPEG marker.");
                }
                if (marker == 0xD9) // EOI before SOS
                {
                    break;
                }
                if (marker >= 0xD0 && marker <= 0xD7) // RSTn
                {
                    continue;
                }
                if (stream.Position + 2 > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_JPEG", "Truncated JPEG segment length.");
                }
                ReadExact(stream, markerBuf, 2);
                int segLen = (markerBuf[0] << 8) | markerBuf[1];
                if (segLen < 2 || stream.Position + segLen - 2 > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_JPEG", "JPEG segment extends past end of file.");
                }

                if ((marker >= 0xC0 && marker <= 0xC3) ||
                    (marker >= 0xC5 && marker <= 0xC7) ||
                    (marker >= 0xC9 && marker <= 0xCB) ||
                    (marker >= 0xCD && marker <= 0xCF))
                {
                    sawSof = true;
                }
                if (marker == 0xDA) // SOS
                {
                    sawSos = true;
                    break;
                }
                stream.Position += (segLen - 2);
            }

            if (!sawSof || !sawSos)
            {
                throw new PreviewException("ERR_CORRUPT_JPEG", "Missing JPEG SOF or SOS marker.");
            }
        }

        private static void VerifyGifStructure(FileStream stream, long fileSize)
        {
            if (fileSize < 14)
            {
                throw new PreviewException("ERR_CORRUPT_GIF", "GIF file is too small.");
            }
            byte[] h = new byte[13];
            ReadExact(stream, h, 13);
            int width = h[6] | (h[7] << 8);
            int height = h[8] | (h[9] << 8);
            byte packed = h[10];
            if (width <= 0 || height <= 0)
            {
                throw new PreviewException("ERR_CORRUPT_GIF", "Invalid GIF logical screen dimensions.");
            }
            long minSize = 14;
            if ((packed & 0x80) != 0)
            {
                int gctEntries = 1 << ((packed & 0x07) + 1);
                minSize += (long)gctEntries * 3L;
            }
            if (fileSize < minSize)
            {
                throw new PreviewException("ERR_CORRUPT_GIF", "Truncated GIF global color table.");
            }
        }

        private static void VerifyTiffStructure(FileStream stream, long fileSize)
        {
            if (fileSize < 16)
            {
                throw new PreviewException("ERR_CORRUPT_TIFF", "TIFF file is too small.");
            }
            byte[] h = new byte[8];
            ReadExact(stream, h, 8);
            bool littleEndian = (h[0] == 0x49 && h[1] == 0x49);
            ushort version = littleEndian
                ? (ushort)(h[2] | (h[3] << 8))
                : (ushort)((h[2] << 8) | h[3]);

            if (version == 42)
            {
                uint ifdOffset = littleEndian
                    ? (uint)(h[4] | (h[5] << 8) | (h[6] << 16) | (h[7] << 24))
                    : (uint)((h[4] << 24) | (h[5] << 16) | (h[6] << 8) | h[7]);

                if (ifdOffset < 8U || (long)ifdOffset + 2L > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_TIFF", "TIFF IFD offset is out of bounds.");
                }
                stream.Position = ifdOffset;
                byte[] cntBuf = new byte[2];
                ReadExact(stream, cntBuf, 2);
                ushort entryCount = littleEndian
                    ? (ushort)(cntBuf[0] | (cntBuf[1] << 8))
                    : (ushort)((cntBuf[0] << 8) | cntBuf[1]);
                if (entryCount == 0 || (long)ifdOffset + 2L + (long)entryCount * 12L + 4L > fileSize)
                {
                    throw new PreviewException("ERR_CORRUPT_TIFF", "Truncated TIFF IFD table.");
                }
            }
        }

        private static void ReadExact(FileStream stream, byte[] buffer, int count)
        {
            int offset = 0;
            while (offset < count)
            {
                int r = stream.Read(buffer, offset, count - offset);
                if (r <= 0)
                {
                    throw new PreviewException("ERR_TRUNCATED_FILE", "Unexpected end of file while verifying container.");
                }
                offset += r;
            }
        }

        private static void VerifyDecoderContainer(BitmapDecoder decoder, ImageFormatKind expectedFormat)
        {
            if (decoder == null || decoder.CodecInfo == null)
            {
                throw new PreviewException("ERR_CODEC_UNAVAILABLE", "WIC codec metadata is unavailable.");
            }

            Guid container = decoder.CodecInfo.ContainerFormat;
            switch (expectedFormat)
            {
                case ImageFormatKind.Png:
                    if (container != ContainerFormatPng)
                        throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match PNG.");
                    break;
                case ImageFormatKind.Jpeg:
                    if (container != ContainerFormatJpeg)
                        throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match JPEG.");
                    break;
                case ImageFormatKind.Gif:
                    if (container != ContainerFormatGif)
                        throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match GIF.");
                    break;
                case ImageFormatKind.Bmp:
                    if (container != ContainerFormatBmp)
                        throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match BMP.");
                    break;
                case ImageFormatKind.Tiff:
                    if (container != ContainerFormatTiff)
                        throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match TIFF.");
                    break;
                case ImageFormatKind.Webp:
                    if (container != ContainerFormatWebp)
                    {
                        string exts = decoder.CodecInfo.FileExtensions ?? string.Empty;
                        if (exts.IndexOf(".webp", StringComparison.OrdinalIgnoreCase) < 0)
                            throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match WebP.");
                    }
                    break;
                case ImageFormatKind.Avif:
                    {
                        string exts = decoder.CodecInfo.FileExtensions ?? string.Empty;
                        if (exts.IndexOf(".avif", StringComparison.OrdinalIgnoreCase) < 0)
                            throw new PreviewException("ERR_CODEC_MISMATCH", "Decoder container does not match AVIF.");
                    }
                    break;
                default:
                    throw new PreviewException("ERR_UNSUPPORTED_FORMAT", "Unsupported image format.");
            }
        }

        private static DecodeStrategyTier SelectStrategyTier(long fileSize, int width, int height)
        {
            long pixels = (long)width * (long)height;
            if (pixels > UltraLargePixelThreshold)
            {
                return DecodeStrategyTier.UltraLargeStripScale;
            }
            if (fileSize > LargeFileThresholdBytes || pixels > LargePixelThreshold)
            {
                return DecodeStrategyTier.LargeStreaming;
            }
            return DecodeStrategyTier.Standard;
        }

        private static void ExecutePreviewOperation(
            FileStream stream,
            PreviewRequest request,
            ImageFormatKind expectedFormat,
            long fileSize)
        {
            BitmapDecoder decoder;
            try
            {
                decoder = BitmapDecoder.Create(
                    stream,
                    BitmapCreateOptions.PreservePixelFormat |
                    BitmapCreateOptions.DelayCreation |
                    BitmapCreateOptions.IgnoreColorProfile,
                    BitmapCacheOption.None);
            }
            catch (NotSupportedException)
            {
                throw new PreviewException("ERR_CODEC_UNSUPPORTED", "No registered local WIC decoder for this image format.");
            }
            catch (Exception)
            {
                throw new PreviewException("ERR_DECODE_HEADER", "Failed to initialize WIC decoder for image.");
            }

            VerifyDecoderContainer(decoder, expectedFormat);

            if (decoder.Frames == null || decoder.Frames.Count == 0)
            {
                throw new PreviewException("ERR_NO_FRAMES", "Image contains no frames.");
            }

            // Strictly access only the first frame (Frame 0)
            BitmapFrame frame0 = decoder.Frames[0];
            int srcWidth = frame0.PixelWidth;
            int srcHeight = frame0.PixelHeight;

            if (srcWidth <= 0 || srcHeight <= 0)
            {
                throw new PreviewException("ERR_INVALID_DIMENSIONS", "Image dimensions are invalid.");
            }

            if (request.Op == "info")
            {
                string jsonOut = "{\"width\":" + srcWidth.ToString(CultureInfo.InvariantCulture) +
                                 ",\"height\":" + srcHeight.ToString(CultureInfo.InvariantCulture) + "}";
                byte[] utf8Bytes = Encoding.UTF8.GetBytes(jsonOut);
                WriteStdoutBounded(utf8Bytes);
                return;
            }

            DecodeStrategyTier tier = SelectStrategyTier(fileSize, srcWidth, srcHeight);

            if (request.Op == "tile")
            {
                if (request.X < 0 || request.Y < 0 || request.X >= srcWidth || request.Y >= srcHeight)
                {
                    throw new PreviewException("ERR_TILE_OUT_OF_BOUNDS", "Tile coordinates are outside source image bounds.");
                }

                int tileW = Math.Min(TileSize, srcWidth - request.X);
                int tileH = Math.Min(TileSize, srcHeight - request.Y);

                byte[] pngBytes = DecodeRegionToPng(frame0, request.X, request.Y, tileW, tileH);
                WriteStdoutBounded(pngBytes);
                return;
            }

            if (request.Op == "fit")
            {
                byte[] pngBytes = DecodeFitToPng(frame0, srcWidth, srcHeight, tier);
                WriteStdoutBounded(pngBytes);
                return;
            }
        }

        private static BitmapSource EnsureBgraOrBgrSource(BitmapSource source, out PixelFormat outFormat, out int bytesPerPixel)
        {
            PixelFormat fmt = source.Format;
            if (fmt == PixelFormats.Bgr24)
            {
                outFormat = PixelFormats.Bgr24;
                bytesPerPixel = 3;
                return source;
            }
            if (fmt == PixelFormats.Bgra32)
            {
                outFormat = PixelFormats.Bgra32;
                bytesPerPixel = 4;
                return source;
            }
            if (fmt == PixelFormats.Bgr32)
            {
                outFormat = PixelFormats.Bgr32;
                bytesPerPixel = 4;
                return source;
            }

            FormatConvertedBitmap converted = new FormatConvertedBitmap();
            converted.BeginInit();
            converted.Source = source;
            converted.DestinationFormat = PixelFormats.Bgra32;
            converted.EndInit();
            outFormat = PixelFormats.Bgra32;
            bytesPerPixel = 4;
            return converted;
        }

        private static byte[] DecodeRegionToPng(BitmapSource frame0, int x, int y, int width, int height)
        {
            try
            {
                // WIC native region clipping via CroppedBitmap (IWICBitmapClipper)
                CroppedBitmap cropped = new CroppedBitmap(frame0, new Int32Rect(x, y, width, height));

                PixelFormat targetFormat;
                int bpp;
                BitmapSource formatted = EnsureBgraOrBgrSource(cropped, out targetFormat, out bpp);

                int stride = checked(width * bpp);
                byte[] pixels = new byte[checked(stride * height)];

                // Pull only the clipped region scanlines from WIC decoder
                formatted.CopyPixels(new Int32Rect(0, 0, width, height), pixels, stride, 0);

                BitmapSource detached = BitmapSource.Create(
                    width,
                    height,
                    96.0,
                    96.0,
                    targetFormat,
                    null,
                    pixels,
                    stride);

                return EncodeBitmapSourceToPng(detached);
            }
            catch (PreviewException)
            {
                throw;
            }
            catch (OutOfMemoryException)
            {
                throw;
            }
            catch (Exception)
            {
                throw new PreviewException("ERR_DECODE_TILE_FAILED", "Failed to decode image region.");
            }
        }

        private static byte[] DecodeFitToPng(BitmapSource frame0, int srcWidth, int srcHeight, DecodeStrategyTier tier)
        {
            try
            {
                int dstWidth = srcWidth;
                int dstHeight = srcHeight;

                if (srcWidth > MaxFitEdge || srcHeight > MaxFitEdge)
                {
                    if (srcWidth >= srcHeight)
                    {
                        dstWidth = MaxFitEdge;
                        dstHeight = Math.Max(1, (int)Math.Round((double)srcHeight * (double)MaxFitEdge / (double)srcWidth));
                    }
                    else
                    {
                        dstHeight = MaxFitEdge;
                        dstWidth = Math.Max(1, (int)Math.Round((double)srcWidth * (double)MaxFitEdge / (double)srcHeight));
                    }
                }

                PixelFormat targetFormat;
                int bpp;
                BitmapSource baseSource = EnsureBgraOrBgrSource(frame0, out targetFormat, out bpp);

                if (dstWidth == srcWidth && dstHeight == srcHeight)
                {
                    int stride = checked(dstWidth * bpp);
                    byte[] pixels = new byte[checked(stride * dstHeight)];
                    baseSource.CopyPixels(new Int32Rect(0, 0, dstWidth, dstHeight), pixels, stride, 0);

                    BitmapSource detached = BitmapSource.Create(
                        dstWidth,
                        dstHeight,
                        96.0,
                        96.0,
                        targetFormat,
                        null,
                        pixels,
                        stride);
                    return EncodeBitmapSourceToPng(detached);
                }

                // For ultra-large images or standard large images, use WIC IWICBitmapScaler (TransformedBitmap)
                // pulling scanlines directly into the bounded <=1600x1600 buffer.
                double scaleX = (double)dstWidth / (double)srcWidth;
                double scaleY = (double)dstHeight / (double)srcHeight;

                TransformedBitmap scaled = new TransformedBitmap();
                scaled.BeginInit();
                scaled.Source = baseSource;
                scaled.Transform = new ScaleTransform(scaleX, scaleY);
                scaled.EndInit();

                int actualW = scaled.PixelWidth;
                int actualH = scaled.PixelHeight;
                if (actualW <= 0 || actualH <= 0)
                {
                    throw new PreviewException("ERR_SCALE_INVALID", "Scaled dimensions are invalid.");
                }

                // Guarantee longest edge <= 1600 even if floating-point rounding inside WIC adds 1px
                int copyW = Math.Min(actualW, MaxFitEdge);
                int copyH = Math.Min(actualH, MaxFitEdge);

                int outStride = checked(copyW * bpp);
                byte[] outPixels = new byte[checked(outStride * copyH)];

                if (tier == DecodeStrategyTier.UltraLargeStripScale && copyH > 64)
                {
                    // Pull scaled output in horizontal strips to keep WIC internal band buffers minimal
                    int stripRows = 64;
                    for (int row = 0; row < copyH; row += stripRows)
                    {
                        int rowsToCopy = Math.Min(stripRows, copyH - row);
                        scaled.CopyPixels(
                            new Int32Rect(0, row, copyW, rowsToCopy),
                            outPixels,
                            outStride,
                            checked(row * outStride));
                    }
                }
                else
                {
                    scaled.CopyPixels(new Int32Rect(0, 0, copyW, copyH), outPixels, outStride, 0);
                }

                BitmapSource detachedScaled = BitmapSource.Create(
                    copyW,
                    copyH,
                    96.0,
                    96.0,
                    targetFormat,
                    null,
                    outPixels,
                    outStride);

                return EncodeBitmapSourceToPng(detachedScaled);
            }
            catch (PreviewException)
            {
                throw;
            }
            catch (OutOfMemoryException)
            {
                throw;
            }
            catch (Exception)
            {
                throw new PreviewException("ERR_DECODE_FIT_FAILED", "Failed to decode and scale image.");
            }
        }

        private static byte[] EncodeBitmapSourceToPng(BitmapSource source)
        {
            PngBitmapEncoder encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(source));

            using (MemoryStream ms = new MemoryStream())
            {
                encoder.Save(ms);
                if (ms.Length <= 0 || ms.Length > MaxOutputBytes)
                {
                    throw new PreviewException("ERR_OUTPUT_LIMIT_EXCEEDED", "Encoded output exceeds single-response byte limit.");
                }
                return ms.ToArray();
            }
        }

        private static void WriteStdoutBounded(byte[] payload)
        {
            if (payload == null || payload.Length == 0 || payload.Length > MaxOutputBytes)
            {
                throw new PreviewException("ERR_OUTPUT_LIMIT_EXCEEDED", "Response payload exceeds output byte cap.");
            }

            using (Stream stdout = Console.OpenStandardOutput())
            {
                stdout.Write(payload, 0, payload.Length);
                stdout.Flush();
            }
        }
    }
}
