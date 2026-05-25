import json, sys
p=r'c:\Users\moise\AppData\Roaming\Code\User\workspaceStorage\a565562ca6811d4863211876c7600c04\GitHub.copilot-chat\chat-session-resources\a1397648-d2bb-40e4-b93f-76bb43fc4832\toolu_vrtx_011anLqPJFUytn8arbLUqiRr__vscode-1778589027020\content.json'
d=json.load(open(p,encoding='utf-8'))
elems=json.loads(d['result'])
print('total:', len(elems))
lo,hi=int(sys.argv[1]),int(sys.argv[2])
for e in elems[lo:hi]:
    idx=e.get('index'); t=e.get('type'); hl=e.get('heading_level'); st=e.get('style','')
    tp=(e.get('text_preview') or '')[:140]
    print(f"{idx:>3} {t:<9} HL={hl} style={st!r:28} {tp}")
