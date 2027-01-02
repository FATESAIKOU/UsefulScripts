import { mount } from './app.js';
import { createShellIo } from './io-shell.js';

const io = createShellIo(window.appHost);
const handle = mount(io, { touch: true, commitOnHidden: true, saveWhileTyping: true });
io.attachHandle(handle);
