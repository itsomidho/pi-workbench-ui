"""Real Pi TODO scrolling, editor isolation, and responsive peek; no model requests."""
import fcntl, json, os, pathlib, pty, re, select, signal, struct, subprocess, tempfile, termios, time
root = pathlib.Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='workbench-todo-pty-') as directory:
    create = '''
import { resolvePiRoot } from './test-support.mjs';
const { SessionManager } = await import(resolvePiRoot() + '/dist/index.js');
const sm = SessionManager.create(process.cwd(), process.env.FIXTURE_DIR);
sm.appendMessage({ role: 'user', content: [{ type: 'text', text: 'Older saved prompt' }], timestamp: Date.now() });
sm.appendMessage({ role: 'user', content: [{ type: 'text', text: 'Newest saved prompt' }], timestamp: Date.now() });
sm.appendCustomEntry('workbench-plan', { title: 'Scroll fixture', workflow: 'demo-workflow', items: Array.from({ length: 9 }, (_, i) => ({ text: 'Task ' + (i + 1), status: i < 6 ? 'completed' : 'pending', ...(i === 6 ? { role: 'qa' } : {}) })) });
console.log(sm.getSessionFile());
'''
    session = subprocess.check_output(['node', '--input-type=module', '-e', create], cwd=root, env=dict(os.environ, FIXTURE_DIR=directory), text=True).strip()
    master, slave = pty.openpty()
    def resize(columns, rows=30):
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
    resize(100)
    process = subprocess.Popen(['pi', '--session', session, '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-context-files', '-e', str(root / 'index.ts')], stdin=slave, stdout=slave, stderr=slave, env=dict(os.environ, TERM='xterm-256color', PI_WORKBENCH_UI_CONFIG=directory + '/ui.json', PI_CODING_AGENT_DIR=directory + '/agent'))
    os.close(slave)
    def drain(seconds):
        output = bytearray(); until = time.monotonic() + seconds
        while time.monotonic() < until:
            if select.select([master], [], [], .1)[0]:
                try: output.extend(os.read(master, 65536))
                except OSError: break
        text = output.decode('utf8', errors='replace')
        text = re.sub(r'\x1b\][^\x07]*(?:\x07|\x1b\\)', '', text)
        return re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', text)
    try:
        text = drain(4)
        assert '5–8 of 9' in text and 'following' in text, text[-5000:]
        assert 'Workflow/skill: demo-workflow' in text and 'Task 7 · Assigned: qa' in text, text[-5000:]
        assert 'CPU:' in text and 'RAM:' in text and 'quota: unavailable' in text, text[-5000:]
        os.write(master, b'/reload\r'); text = drain(1.5)
        assert 'Reloaded keybindings' in text and 'Task 7 · Assigned: qa' in text, text[-5000:]
        assert 'RAM:' in text and 'quota: unavailable' in text, text[-5000:]
        os.write(master, b'\x1b[A'); text = drain(.6)
        assert 'Newest saved prompt' in text, text[-5000:]
        os.write(master, b'\x1b[A'); text = drain(.6)
        assert 'Older saved prompt' in text, text[-5000:]
        os.write(master, b'\x1b[B'); text = drain(.6)
        assert 'Newest saved prompt' in text, text[-5000:]
        os.write(master, b'\x03'); drain(.5)
        # Alt+letter uses an Escape prefix. Plain arrows remain history keys.
        os.write(master, b'\x1bk'); text = drain(.7)
        assert '4–7 of 9' in text and '/todos follow' in text, text[-5000:]
        os.write(master, b'\x1bj'); text = drain(.7)
        assert '5–8 of 9' in text, text[-5000:]
        os.write(master, b'/todos follow\r'); text = drain(.8)
        assert 'following' in text, text[-5000:]
        os.write(master, 'draft 日本語'.encode()); drain(.5)
        os.write(master, b'\x1bk'); text = drain(.7)
        assert '4–7 of 9' in text and '/todos follow' in text, text[-5000:]
        os.write(master, b'\x1bj'); text = drain(.7)
        assert '5–8 of 9' in text, text[-5000:]
        resize(40); process.send_signal(signal.SIGWINCH); text = drain(.7)
        assert 'draft 日本語' in text and '5–8 of 9' in text and 'Task 7 · Assigned: qa' in text, text[-5000:]
        assert process.poll() is None and 'TypeError:' not in text
        print('PASS: real Pi built-in metrics without companion after reload; TODO assignments, resize, auto-follow, history, scroll and draft isolation')

        widget_title = 'TODO · Scroll fixture'
        peek_title = 'TODO 6/9 · Scroll fixture'
        def change_size(columns, rows):
            resize(columns, rows)
            process.send_signal(signal.SIGWINCH)
            return drain(.8)
        os.write(master, b'\x03'); drain(.5)
        change_size(120, 19)
        os.write(master, b'/todos peek\r'); text = drain(.8)
        assert '[pending] Task 9' in text and peek_title not in text, text[-5000:]
        text = change_size(119, 19)
        assert widget_title in text, text[-5000:]

        change_size(120, 20)
        os.write(master, b'/todos peek\r'); text = drain(.8)
        assert peek_title in text and widget_title not in text, text[-5000:]
        assert all(f'Task {i}' in text for i in range(1, 10)), text[-5000:]
        assert 'Commands: /todos all' in text and re.search(r'╰ /todos peek to close[^╯]*╯', text), text[-5000:]

        for columns, rows in [(99, 20), (120, 19)]:
            text = change_size(columns, rows)
            assert widget_title in text and peek_title not in text, text[-5000:]
            text = change_size(120, 20)
            assert peek_title in text and widget_title not in text, text[-5000:]
            assert re.search(r'╰ /todos peek to close[^╯]*╯', text), text[-5000:]
        os.write(master, b'/todos peek\r'); text = drain(.8)
        assert widget_title in text and peek_title not in text, text[-5000:]
        assert process.poll() is None
        print('PASS: real Pi TODO peek fits at 20 rows, falls back at 19 rows, and swaps surfaces on resize and close')
    finally:
        process.terminate()
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait()
        os.close(master)
