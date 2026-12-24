using System;
using System.IO;
using System.Collections.Generic;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

// One process per pass. No paths, subprocesses or persistent plaintext in this codec.
public sealed class SuccessorVault
{
    const int Page = 4096, Frame = 4194304, Count = 2816;
    const string PriorRaw = "23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b";
    static readonly byte[] Zero = new byte[Page];
    readonly List<byte[]> slabs = new();
    readonly Dictionary<ulong,int> index = new();
    readonly int limit;
    int stored;
    bool started, seeded;

    public SuccessorVault(int mib)
    {
        Check(mib >= 256 && mib <= 8192 && mib % 256 == 0);
        limit = mib * 256;
    }

    static void Check(bool ok)
    {
        if (!ok) throw new InvalidDataException("SUCCESSOR_VAULT_MISMATCH");
    }
    static string Hex(byte[] value) => Convert.ToHexString(value).ToLowerInvariant();
    static byte[] Nonce(int n)
    {
        var b = new byte[12];
        BitConverter.GetBytes(n).CopyTo(b,8);
        return b;
    }
    Span<byte> Slot(int id)
    {
        Check(id > 0 && id <= stored);
        return slabs[(id-1)/1024].AsSpan(((id-1)%1024)*Page,Page);
    }

    // Hash only accelerates lookup. A collision never establishes equality.
    int Lookup(ReadOnlySpan<byte> page)
    {
        if (page.SequenceEqual(Zero)) return 0;
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(page,hash);
        ulong bucket = BitConverter.ToUInt64(hash);
        if (index.TryGetValue(bucket,out int id))
            return page.SequenceEqual(Slot(id)) ? id : -1;
        if (stored < limit)
        {
            if (stored%1024 == 0) slabs.Add(new byte[Frame]);
            index.Add(bucket,++stored);
            page.CopyTo(Slot(stored));
        }
        return -1;
    }

    // Read the complete pinned v1 object afresh, including unindexed tail frames.
    public void Seed(Stream input, byte[] key, string identity, long bytes, string pin)
    {
        Check(!started && !seeded && key.Length == 32);
        using var aes = new AesGcm(key,16);
        using var raw = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        using var wire = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] frame = new byte[Frame], prefix = new byte[4], tag = new byte[16];
        byte[] cipher = new byte[Frame+65536], plain = new byte[cipher.Length];
        for (int i=0;i<Count;i++)
        {
            input.ReadExactly(prefix);
            int n = BitConverter.ToInt32(prefix);
            Check(n>0 && n<=cipher.Length && bytes>=20+n);
            bytes -= 20+n;
            input.ReadExactly(cipher,0,n);
            input.ReadExactly(tag);
            wire.AppendData(prefix);
            wire.AppendData(cipher,0,n);
            wire.AppendData(tag);
            aes.Decrypt(Nonce(i),cipher.AsSpan(0,n),tag,plain.AsSpan(0,n),
                Encoding.UTF8.GetBytes(FormattableString.Invariant($"isolated-ui/v1|{identity}|{i}|2816|{n}")));
            using var buffer = new MemoryStream(plain,0,n,false);
            using var gzip = new GZipStream(buffer,CompressionMode.Decompress);
            gzip.ReadExactly(frame);
            Check(gzip.ReadByte()==-1);
            raw.AppendData(frame);
            for (int j=0;j<Frame && stored<limit;j+=Page) Lookup(frame.AsSpan(j,Page));
        }
        Check(bytes==0 && input.ReadByte()==-1 && Hex(wire.GetHashAndReset())==pin &&
              Hex(raw.GetHashAndReset())==PriorRaw);
        seeded=true;
    }

    // Fixed-size sealed packets hide all record boundaries and references.
    sealed class Packets : Stream
    {
        readonly Stream wire;
        readonly string identity;
        readonly AesGcm aes;
        readonly IncrementalHash digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        readonly byte[] plain = new byte[Frame-16], packet = new byte[Frame];
        readonly long expected;
        int offset=4, end=4, number;
        public override long Length => (long)number*Frame;
        public Packets(Stream s,byte[] key,string aad,long bytes,bool write)
        {
            wire=s;
            identity=aad;
            expected=bytes;
            CanWrite=write;
            if (s!=null)
            {
                Check(key.Length==32 && bytes>0 && bytes<=12L*1024*1024*1024 && bytes%Frame==0);
                aes=new AesGcm(key,16);
            }
            else Check(write && bytes==0);
        }
        byte[] Aad() => Encoding.UTF8.GetBytes(FormattableString.Invariant(
            $"isolated-ui/v2|{identity}|{expected}|{number}"));
        void Seal()
        {
            Check(number<3072 && (wire==null || Length<expected));
            if (wire!=null)
            {
                BitConverter.GetBytes(offset).CopyTo(plain,0);
                Array.Clear(plain,offset,plain.Length-offset);
                aes.Encrypt(Nonce(number),plain,packet.AsSpan(0,plain.Length),packet.AsSpan(plain.Length),Aad());
                digest.AppendData(packet);
                wire.Write(packet);
            }
            number++;
            offset=4;
        }
        public override void Write(byte[] buffer,int start,int size)
        {
            Check(CanWrite);
            while (size>0)
            {
                int n=Math.Min(size,plain.Length-offset);
                Buffer.BlockCopy(buffer,start,plain,offset,n);
                offset+=n; start+=n; size-=n;
                if (offset==plain.Length) Seal();
            }
        }
        public override int Read(byte[] buffer,int start,int size)
        {
            Check(CanRead);
            if (size==0) return 0;
            if (offset==end)
            {
                if (Length==expected) return 0;
                wire.ReadExactly(packet);
                digest.AppendData(packet);
                aes.Decrypt(Nonce(number),packet.AsSpan(0,plain.Length),packet.AsSpan(plain.Length),plain,Aad());
                number++;
                end=BitConverter.ToInt32(plain);
                Check(end>4 && end<=plain.Length && (Length==expected || end==plain.Length)
                      && !plain.AsSpan(end).ContainsAnyExcept((byte)0));
                offset=4;
            }
            int n=Math.Min(size,end-offset);
            Buffer.BlockCopy(plain,offset,buffer,start,n);
            offset+=n;
            return n;
        }
        public string Finish()
        {
            if (CanWrite && offset>4) Seal();
            if (wire==null) return "";
            Check(Length==expected && (CanWrite || (offset==end && wire.ReadByte()==-1)));
            return Hex(digest.GetHashAndReset());
        }
        protected override void Dispose(bool disposing)
        {
            aes?.Dispose();
            digest.Dispose();
            base.Dispose(disposing);
        }
        public override bool CanWrite { get; }
        public override bool CanRead => !CanWrite;
        public override bool CanSeek => false;
        public override void Flush() {}
        public override long Position {get=>throw new NotSupportedException(); set=>throw new NotSupportedException();}
        public override void SetLength(long length)=>throw new NotSupportedException();
        public override long Seek(long n,SeekOrigin origin)=>throw new NotSupportedException();
    }

    public long Bytes { get; private set; }
    public string WireHash { get; private set; }
    public byte[] Run(Stream source, Stream wire, byte[] key, string identity, long expected,
                      string rawPin, byte[] bundle, int bundleSize, string bundlePin, bool prior)
    {
        Check(!started && seeded==prior && bundleSize>0 && bundleSize<=256*1024*1024);
        started=true;
        bool encode=source!=null;
        if (!encode) bundle=new byte[bundleSize];
        using var packets=new Packets(wire,key,identity,expected,encode);
        using var raw=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] frame=new byte[Frame], token=new byte[4];
        using (var zip=encode ? new BrotliStream(packets,CompressionLevel.Optimal,true)
                              : new BrotliStream(packets,CompressionMode.Decompress,true))
        {
            if (encode) zip.Write(bundle);
            else zip.ReadExactly(bundle);
            Check(bundle.Length==bundleSize && Hex(SHA256.HashData(bundle))==bundlePin);
            for (int i=0;i<Count;i++)
            {
                if (encode) source.ReadExactly(frame);
                for (int j=0;j<Frame;j+=Page)
                {
                    Span<byte> page=frame.AsSpan(j,Page);
                    if (encode)
                    {
                        int id=Lookup(page);
                        BitConverter.TryWriteBytes(token,id);
                        zip.Write(token);
                        if (id==-1) zip.Write(page);
                    }
                    else
                    {
                        zip.ReadExactly(token);
                        int id=BitConverter.ToInt32(token);
                        if (id==-1)
                        {
                            zip.ReadExactly(page);
                            Check(Lookup(page)==-1);
                        }
                        else if (id==0) page.Clear();
                        else Slot(id).CopyTo(page);
                    }
                }
                raw.AppendData(frame);
            }
            Check((encode ? source.ReadByte() : zip.ReadByte())==-1 && Hex(raw.GetHashAndReset())==rawPin);
        }
        WireHash=packets.Finish();
        Bytes=packets.Length;
        return encode ? Array.Empty<byte>() : bundle;
    }
}
