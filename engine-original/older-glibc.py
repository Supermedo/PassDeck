# Makes a program ask for the long-standing version of math functions that glibc 2.43 only gave a new version tag.
# The old ones are still in every glibc. Changes one table entry, and only if every function behind it is a known one.
import struct, sys
src, dst = sys.argv[1:]; d = bytearray(open(src,'rb').read())
KNOWN = {b'acosf', b'atan2f'}; NEW, OLD = b'GLIBC_2.43', b'GLIBC_2.2.5'
elfhash = lambda s: __import__('functools').reduce(lambda h,c: ((h:=((h<<4)+c)&0xffffffff) ^ ((h&0xf0000000)>>24)) & ~(h&0xf0000000) & 0xffffffff, s, 0)
shoff, = struct.unpack_from('<Q',d,0x28); n, = struct.unpack_from('<H',d,0x3c)
secs = [struct.unpack_from('<IIQQQQIIQQ',d,shoff+64*i) for i in range(n)]
dynsym = next(s for s in secs if s[1]==11); versym = next(s for s in secs if s[1]==0x6fffffff); need = next(s for s in secs if s[1]==0x6ffffffe)
strs = secs[dynsym[6]][4]; name = lambda o: bytes(d[strs+o:d.index(0,strs+o)])
entries = []; p = need[4]
while True:
    _, cnt, file, aux, nxt = struct.unpack_from('<HHIII',d,p); q = p+aux
    for _ in range(cnt):
        h, fl, other, nm, an = struct.unpack_from('<IHHII',d,q); entries.append((q, name(file), name(nm), other, nm, h)); q += an
    if not nxt: break
    p += nxt
new = [e for e in entries if e[2]==NEW]
if not new: open(dst,'wb').write(d); print('nothing to change'); sys.exit()
assert len(new)==1 and new[0][1]==b'libm.so.6', new
old = next(e for e in entries if e[2]==OLD); assert old[5]==elfhash(OLD)
users = {name(struct.unpack_from('<I',d,dynsym[4]+24*i)[0]) for i in range(dynsym[5]//24) if struct.unpack_from('<H',d,versym[4]+2*i)[0]&0x7fff==new[0][3]}
assert users and users <= KNOWN, users
struct.pack_into('<I',d,new[0][0],old[5]); struct.pack_into('<I',d,new[0][0]+8,old[4])
open(dst,'wb').write(d); print('now uses the older version of:', b', '.join(sorted(users)).decode())
