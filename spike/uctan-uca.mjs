import * as S from '@stellar/stellar-sdk';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const { Keypair, Networks, rpc, nativeToScVal, scValToNative, Address, Contract, TransactionBuilder, xdr, hash, StrKey, Asset } = S;
const F='CDLLFDLMXRLDA37GPOWUBDZDBRTYONRLIWHEEZDBDXN7XMG245XSMUW2', NP=Networks.TESTNET;
const srv=new rpc.Server('https://soroban-testnet.stellar.org'); const T=Asset.native().contractId(NP);
const dir=mkdtempSync(join(process.argv[2],'klasör Ü '));
const key=join(dir,'id_ed25519'); execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-C','x','-f',key]);
console.log('anahtar yolu:',key);
const pub=Buffer.from(readFileSync(key+'.pub','utf8').split(' ')[1],'base64').subarray(19);
const payer=Keypair.random(), relay=Keypair.random(), to=Keypair.random();
await Promise.all([payer,relay].map(k=>fetch('https://friendbot.stellar.org/?addr='+k.publicKey())));
const deadline=BigInt(Math.floor(Date.now()/1000)+86400);
const b=v=>xdr.ScVal.scvBytes(v), ad=a=>new Address(a).toScVal();
const terms=[xdr.ScVal.scvVec([b(pub)]),ad(payer.publicKey()),nativeToScVal(deadline,{type:'u64'})];
const salt=hash(xdr.ScVal.scvVec(terms).toXDR());
const pre=xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({networkId:hash(Buffer.from(NP)),contractIdPreimage:xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({address:new Address(F).toScAddress(),salt}))}));
const local=StrKey.encodeContract(hash(pre.toXDR()));
async function tx(k,id,fn,args,send){ const a=await srv.getAccount(k.publicKey());
 let t=new TransactionBuilder(a,{fee:'1000000',networkPassphrase:NP}).addOperation(new Contract(id).call(fn,...args)).setTimeout(60).build();
 if(!send){const s=await srv.simulateTransaction(t); if(s.error) throw Error(s.error.split('\n')[0]); return scValToNative(s.result.retval)}
 t=await srv.prepareTransaction(t); t.sign(k); const s=await srv.sendTransaction(t); const g=await srv.pollTransaction(s.hash,{attempts:30}); return g.status+' '+s.hash }
// iade zarfi: kisa sure, once kurulur, sonda iade edilir
const rdl=BigInt(Math.floor(Date.now()/1000)+30), rterms=[terms[0],terms[1],nativeToScVal(rdl,{type:'u64'})];
const raddr=await tx(payer,F,'address',rterms,false);
console.log('iade zarfina odeme',await tx(payer,T,'transfer',[ad(payer.publicKey()),ad(raddr),nativeToScVal(30000000n,{type:'i128'})],true));
const onchain=await tx(payer,F,'address',terms,false);
console.log('adres agsiz == fabrika:',local===onchain);
console.log('odeme',await tx(payer,T,'transfer',[ad(payer.publicKey()),ad(local),nativeToScVal(20000000n,{type:'i128'})],true));
console.log('hash turu:',hash(Buffer.from(NP)).constructor.name, String(hash(Buffer.from(NP)).toString('hex')).slice(0,20));
const msg=`dotssh-v1\nnetwork:${Buffer.from(hash(Buffer.from(NP))).toString('hex')}\nenvelope:${local}\ntoken:${T}\nto:${to.publicKey()}\n`;
const ist=execFileSync('ssh-keygen',['-q','-Y','sign','-n','dotssh','-f',key],{input:msg,stdio:['pipe','pipe','ignore']}).toString();
const mf=join(dir,'m.txt'); writeFileSync(mf,msg); execFileSync('ssh-keygen',['-q','-Y','sign','-n','dotssh','-f',key,mf],{stdio:'ignore'});
const out=readFileSync(mf+'.sig','utf8');
const dec=s=>Buffer.from(s.split('\n').map(l=>l.trim()).filter(l=>l&&!l.startsWith('---')).join(''),'base64');
console.log('stdin==dosya:',dec(ist).equals(dec(out)),'uzunluk',dec(ist).length,dec(out).length);
const crlf=join(dir,'c.txt'); writeFileSync(crlf,msg.replace(/\n/g,'\r\n')); execFileSync('ssh-keygen',['-q','-Y','sign','-n','dotssh','-f',key,crlf],{stdio:'ignore'});
console.log('stdin==CRLF metin:',dec(ist).equals(dec(readFileSync(crlf+'.sig','utf8'))));
const raw=Buffer.from(out.split('\n').filter(l=>l&&!l.startsWith('---')).join(''),'base64'); const sig=raw.subarray(raw.length-64);
console.log('alma (gonderen: ucuncu hesap)',await tx(relay,F,'claim',[...terms,ad(T),ad(to.publicKey()),nativeToScVal(0,{type:'u32'}),b(sig)],true));
console.log('alici XLM',(await (await fetch('https://horizon-testnet.stellar.org/accounts/'+to.publicKey())).json()).balances[0].balance);
for(;;){ try{ console.log('iade (tetikleyen: ucuncu hesap)',await tx(relay,F,'refund',[...rterms,ad(T)],true)); break }catch(e){ if(Date.now()/1000>Number(rdl)+40) throw e; await new Promise(r=>setTimeout(r,3000)) } }
