# Closing tags written inside a script's strings are escaped (`<\/head>` reads the same to JavaScript), so a host
# that splices before the first `</head>` it finds cannot cut the script in two.
import re, sys
src, out = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8', newline='').read()
n = 0
def esc(m):
    global n
    body, k = re.subn(r'</(head|body|html)>', r'<\\/\1>', m.group(2))
    n += k
    return m.group(1) + body + m.group(3)
s = re.sub(r'(<script\b[^>]*>)(.*?)(</script>)', esc, s, flags=re.S)
open(out, 'w', encoding='utf-8', newline='').write(s)
print('escaped', n)
