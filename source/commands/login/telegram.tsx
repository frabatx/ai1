import React from 'react';
import {option} from 'pastel';
import zod from 'zod';
import {logIn} from '../../connectors/telegram/login.js';
import QrLogin from '../../ui/components/qr-login.js';

export const description = 'Log in to Telegram';

export const options = zod.object({
	new: zod
		.boolean()
		.default(false)
		.describe(
			option({
				alias: 'n',
				description: 'Log in again even if you already are',
			}),
		),
});

type Properties = {
	readonly options: zod.infer<typeof options>;
};

const steps = [
	'Open Telegram on your phone',
	'Go to Settings, Devices, Link Desktop Device',
	'Frame this code',
];

export default function LoginTelegram({options}: Properties) {
	return (
		<QrLogin
			title="Log in to Telegram"
			steps={steps}
			logIn={async screen => logIn(screen, options.new)}
		/>
	);
}
