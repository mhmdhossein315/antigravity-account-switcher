using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class WinCredCli {
    [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);

    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredDelete(string target, int type, int flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    public static extern void CredFree(IntPtr cred);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public long LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    public static string Read(string target) {
        IntPtr credPtr;
        if (CredRead(target, 1, 0, out credPtr)) {
            try {
                CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
                byte[] blob = new byte[cred.CredentialBlobSize];
                Marshal.Copy(cred.CredentialBlob, blob, 0, cred.CredentialBlobSize);
                return Encoding.UTF8.GetString(blob);
            } finally {
                CredFree(credPtr);
            }
        }
        return null;
    }

    public static bool Write(string target, string user, string secret) {
        byte[] blob = Encoding.UTF8.GetBytes(secret);
        IntPtr blobPtr = Marshal.AllocHGlobal(blob.Length);
        try {
            Marshal.Copy(blob, 0, blobPtr, blob.Length);
            CREDENTIAL cred = new CREDENTIAL();
            cred.Type = 1;
            cred.TargetName = target;
            cred.UserName = user;
            cred.CredentialBlob = blobPtr;
            cred.CredentialBlobSize = blob.Length;
            cred.Persist = 2;
            return CredWrite(ref cred, 0);
        } finally {
            Marshal.FreeHGlobal(blobPtr);
        }
    }

    public static int Main(string[] args) {
        if (args.Length < 2) {
            Console.Error.WriteLine("Usage: WinCred.exe <read|write|delete> <target> [userName] [base64Payload]");
            return 1;
        }

        string action = args[0].ToLowerInvariant();
        string target = args[1];

        if (action == "read") {
            string raw = Read(target);
            if (!string.IsNullOrEmpty(raw)) {
                Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(raw)));
            }
            return 0;
        }

        if (action == "write") {
            string user = args.Length >= 3 && !string.IsNullOrEmpty(args[2]) ? args[2] : "antigravity";
            string b64 = args.Length >= 4 ? args[3] : Console.In.ReadToEnd().Trim();
            if (string.IsNullOrEmpty(b64)) {
                Console.Error.WriteLine("Base64Payload is required for write");
                return 1;
            }
            string raw = Encoding.UTF8.GetString(Convert.FromBase64String(b64));
            bool ok = Write(target, user, raw);
            Console.WriteLine(ok ? "True" : "False");
            return ok ? 0 : 1;
        }

        if (action == "delete") {
            bool ok = CredDelete(target, 1, 0);
            Console.WriteLine(ok ? "True" : "False");
            return 0;
        }

        return 1;
    }
}
