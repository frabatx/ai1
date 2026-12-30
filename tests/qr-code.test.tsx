/* eslint-disable @typescript-eslint/no-unsafe-call */

import React from 'react';
import test from 'ava';
import {render} from 'ink-testing-library';
import QrCode from '../source/ui/components/qr-code.js';

test('a QR code has two of its rows in each line, and light around it', t => {
	const {lastFrame, unmount} = render(<QrCode text="https://example.com" />);
	t.teardown(unmount);
	const lines = String(lastFrame()).split('\n');
	// 25 squares and a border of 2
	t.is(lines.length, 15);
	t.is(lines[1]!.trim().slice(0, 7), '█▀▀▀▀▀█');
	t.is(lines[4]!.trim().slice(0, 7), '▀▀▀▀▀▀▀');
});
