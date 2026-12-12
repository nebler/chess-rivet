# A small KRK search engine. Squares are a1=0 .. h8=63. White owns the rook.
# The same process and transposition table serve each command across a fork.
function abs(n) { return n<0?-n:n }
function max(a,b) { return a>b?a:b }
function dist(a,b) { return max(abs(a%8-b%8),abs(int(a/8)-int(b/8))) }
function check(w,r,b) {
  if (r<0) return 0
  if (r%8!=b%8 && int(r/8)!=int(b/8)) return 0
  return dist(r,w)+dist(w,b)!=dist(r,b) || (r%8==b%8 ? w%8!=r%8 : int(w/8)!=int(r/8))
}
function sq(i) { return substr("abcdefgh",i%8+1,1) (int(i/8)+1) }
function search(w,r,b,white,depth,  key,to,n,v,best,move,from,t,nr,step,j,legal,a) {
  key=w ":" r ":" b ":" white ":" depth
  if (key in score) { hits++; return score[key] }
  nodes++
  if (r<0) return 0
  if (!depth) return 500+10*dist(b,27)-dist(w,b)
  best=white?-20000:20000
  from=white?w:b
  for (j=1;j<=8;j++) {
    to=from+delta[j]
    if (to<0 || to>63 || dist(from,to)!=1 || dist(to,white?b:w)<=1) continue
    if (white && to==r) continue
    nr=(to==r?-1:r)
    if (!white && check(w,nr,to)) continue
    legal++
    v=search(white?to:w,nr,white?b:to,!white,depth-1)
    if (white?v>best:v<best) { best=v; move=sq(from) sq(to) }
  }
  if (white) for (j=1;j<=4;j++) {
    step=delta[j]
    for (to=r+step;to>=0 && to<64 && dist(to-step,to)==1 && to!=w && to!=b;to+=step) {
      legal++
      v=search(w,to,b,0,depth-1)
      if (v>best) { best=v; move=sq(r) sq(to) }
    }
  }
  if (!legal) best=check(w,r,b)?10000+depth:0
  pv[key]=move
  score[key]=best
  return best
}
BEGIN {
  split("1 -1 8 -8 7 -7 9 -9",delta," ")
  while ((getline line < "input")>0) {
    close("input")
    split(line,p," ")
    key=p[1] ":" p[2] ":" p[3] ":" p[4] ":" p[5]
    value=search(p[1]+0,p[2]+0,p[3]+0,p[4]+0,p[5]+0)
    print pid,marker,++seq,nodes,hits+0,value,pv[key] > "output"
    close("output")
  }
}
