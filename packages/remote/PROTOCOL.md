# CodeKiln remote protocol 1 (Node/JVM contract)

This package replaces the deleted pair protocol. It owns only transport, cryptography and session envelopes; authorization, device persistence and RPC business handlers belong to Main. No Electron/DOM. Relay protocol is unchanged: `../relay-go/PROTOCOL.md` is authoritative.

## Connection and Noise

RawTransport: `send(data:Uint8Array):void; close():void; onMessage(listener:(data:Uint8Array)=>void):()=>void; onClose(listener:()=>void):()=>void`. Incoming records are buffered until a listener is installed (bounded). TCP record = u16BE length (1..65535), then that many bytes. WebSocket binary message = one raw record.

First initiator record: u8 mode (1 IK, 2 IKpsk1), then only for mode2 a 16-byte pairing id, then Noise message1. Responder record2 is unprefixed Noise message2. Protocol names `Noise_IK_25519_AESGCM_SHA256` / `Noise_IKpsk1_25519_AESGCM_SHA256`; empty prologue, responder static premessage. Standard Noise IK tokens: -> e,es,s,ss[,psk]; <- e,ee,se. For psk pattern, every e also MixKey(e). AES-GCM nonce = four zero bytes + u64BE (standard Noise rev34 AESGCM); AD = handshake hash (empty for transport). Split yields initiator send=k1, receive=k2, responder reversed. REKEY = EncryptWithAd(empty, empty, nonce=2^64-1, plaintext=32 zero bytes)[0:32], preserving nonce.

Encrypted handshake payloads are UTF8 JSON `{name,model}` (initiator), `{name}` (host). Main checks shape/identity and requires explicit confirmation before paired session authorization. After successful handshake, Channel carries hello/welcome.

Exports: `NoiseKeyPair {privateKey,publicKey}` (raw32); `generateKeyPair()`, `keyPairFromPrivate(raw32)`; `new NoiseHandshake({role:'initiator'|'responder',staticKey,remoteStatic?,psk?,ephemeralKey?})`; `writeMessage(payload?)`, `readMessage(message)` return Uint8Array; getters complete, remoteStatic, handshakeHash; `split():{send:CipherState,receive:CipherState}`. `new CipherState(key32)`, encrypt/decrypt(data,ad?), rekey(). Authentication failure is fatal; no nonce reuse/retry.

## Channel

`new Channel({transport,send,receive})`; `sendJson(value,priority?:'high'|'normal')`, `sendBytes(streamId,data,final?)`, `onJson(listener)`, `onBytes(listener:(event:{streamId:number,data:Uint8Array,final:boolean})=>void)`, `onClose(listener)`, `close()`. Listener installation drains bounded pre-handler buffers.

Each encrypted record contains plaintext padded with zero bytes to the next power of two, minimum32. Header 18 bytes: kind u8 (JSON0, bytes1, rekey2), flags u8 (compressed1, final2), messageId u32BE, fragmentIndex u16BE, fragmentCount u16BE, streamId u32BE, bodyLength u32BE. Body follows; remaining padding must be zero. Body fragments <=16384; padded plaintext <=32768 (+16 AEAD tag). JSON >1024 bytes uses raw DEFLATE only if smaller. Compression covers whole message before fragmentation. Max encoded AND decoded message32MiB; max aggregate assembling data32MiB, max128 active messages, assembly timeout30s (fatal). Fragment counts/order/metadata must agree; contiguous per-message indices starting0. JSON streamId0 and final=false; bytes not compressed, final bit is delivered at complete message. Message ids start1, monotonically increase per sender, never wrap; fragments can interleave. Normal queue sends one fragment per event-loop tick, high queue wins next tick. Rekey every1GiB plaintext or1h: kind2 with empty body, id0,index0,count1,stream0,flags0 encrypted with old key, then sender rekeys. Receiver rekeys after authenticating control. Any malformed/authentication failure closes connection.

## Pairing

`PairingData {version:1|2|3,expiresAt:number,id:Uint8Array,hostKey:Uint8Array,psk:Uint8Array,name:string,addresses:string[],relay?:{origin:string,hostId:string,pin?:string}}`.
Binary: version u8, expiresAt u64BE milliseconds, id16, hostKey32, psk32, name u16BE length+UTF8, addressCount u8, each address u16BE length+UTF8; v>=2 relay origin and hostId strings; v3 pin32 (base64url in object). No trailing bytes. `encodePairingCode(data)` = `codekiln://pair#` + unpadded canonical base64url; `decodePairingCode(code,now=Date.now())` rejects malformed/expired data. TTL <=5min. IPv6 addresses bracketed. Relay origin HTTPS or HTTP loopback only; hostId lowercase base32 26 chars. v2 has no pin. `verificationCode(hash)` = first u32BE of SHA256(hash) modulo1e6, zero-padded6. `new PairingWindow(data,now?)`, `.data`, `.valid(now?)`, `.fail()`, `.consume()`; invalid after5 failures, expiry or consume.

## Relay / TCP

`parseRelayLink(link):{origin,accessKey,pin?}` accepts authoritative relay link syntax; `generateRelayKeyPair()` raw Ed25519; `relayHostId(publicKey)` SHA256 first16 in lowercase base32; `signRelayChallenge(privateKey,origin,hostId,nonce)` returns base64url Ed25519 signature of exact four-line text. `connectWebSocket(url,pin?)` Promise<WebSocket> checks SHA256 DER SPKI before resolving or sending application bytes. Pin supplied = pin-only trust (issuer/name/time ignored), no pin = ordinary TLS validation.

`new RelayHost({origin,accessKey,identity,pin?,onConnection:(RawTransport)=>void,onState?:(state:string)=>void})`; `.start():Promise<void>` resolves ready; `.close()`; `.rtt`; challenge->sign-in->ready; incoming->open accept->onConnection. Automatic bounded exponential reconnect except replaced/unauthorized. `new RelayDevice({origin,hostId,pin?})`; `.connect():Promise<RawTransport>` resolves only on joined. Binary received before handlers is retained. No device token. `.close()`. Control ping/pong measures RTT. `new FakeRelay({accessKey?})`; `.start():Promise<string>` HTTP loopback origin; `.close():Promise<void>`; real WebSocket server validates signatures, joins and forwards records.

`new StreamTransport(socket)`; `new DirectListener(onConnection, {host?,port?}?)`, `.listen():Promise<number>`, `.close():Promise<void>`, `.addresses():string[]`; `connectDirect(address:string):Promise<RawTransport>` (host:port/bracket IPv6). `localAddresses(port)` enumerates interfaces.

## Session JSON / outbox / standby

Strict parser `parseMessage(unknown):ProtocolMessage` rejects unknown fields/types, non-safe/nonnegative seq/id, empty/overlong names, invalid JSON data. `negotiateVersion(hello,min=1,max=1):number` throws on disjoint ranges. Messages:

* hello `{type:'hello',minVersion:1,maxVersion:1,features:string[],resume?:{token:string,seq:number}}`
* welcome `{type:'welcome',version:1,features:string[],token:string,resumed:boolean}`
* req `{type:'req',id:string,method:string,params:JSON}`
* res `{type:'res',id:string,ok:true,result:JSON,seq?:number}` or `{type:'res',id:string,ok:false,error:{code:string,message:string},seq?:number}`
* evt `{type:'evt',event:string,data:JSON,seq?:number}`
* ack `{type:'ack',seq:number}`; pace `{type:'pace',mode:'foreground'|'background'}`
* resync `{type:'resync'}`; closing `{type:'closing',reason:string}`; standby.promote `{type:'standby.promote'}`.

Large RPC result convention: result `{streamId:number,size:number}` with `evt event:'response.stream',data:{id,streamId,size}` followed by bytes(final=true). RPC authorization is upstream.

`new Outbox({now?,maxBytes?,maxMessages?}?)`; `.enqueue(message)=>{...message,seq}` (only res/evt), `.ack(seq)`, `.replay(after)=>messages|undefined` on missing/expired gap, `.setPace(mode)`. Sequences start1; ack only through highest emitted sequence, never backwards. foreground retention60s, background300s, default max32MiB/4096; eviction creates detectable replay gap. `new ResumeTokens({now?,ttlMs?}?)`, `.issue(identity)`, `.verify(token,identity)`, `.revoke(token)`; random32-byte token bound to exact upstream identity, TTL5min. Reuse is allowed within TTL for reconnect, revoke on unpair.

`new Standby({active:Channel,standby?:Channel,onPromote?})`; `.sendJson`, `.sendBytes`, `.promote()`, `.close()`, `.active`. Active-close or explicit promote sends standby.promote on backup before switching. Backup only processes promotion until promoted; application owner installs receive handlers on both Channels and gates using active identity. Heartbeat uses relay ping/pong, not application RPC.

## Shared vectors

`vectors/*.json` uses lowercase hex for byte fields. Noise vectors contain fixed static/ephemeral private/public keys, PSK if any, exact message payloads/message bytes/hash, transport ciphertext and rekey ciphertext. Channel and pairing vectors record complete plaintext/ciphertext or binary code. Relay vectors are authoritative in `../relay-go/relay/testdata/relay-vectors.json` and are tested unchanged.
