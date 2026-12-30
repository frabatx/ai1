import React from 'react';
import {option} from 'pastel';
import zod from 'zod';
import LoginView from '../../connectors/instagram/login-view.js';

export const description = 'Log in to Instagram';

export const options = zod.object({
	new: zod
		.boolean()
		.default(false)
		.describe(
			option({
				alias: 'n',
				description: 'Ask for the password even if you are already logged in',
			}),
		),
	sms: zod
		.boolean()
		.default(false)
		.describe(
			option({
				description:
					'Get the code with a text message instead of the authenticator app',
			}),
		),
	verbose: zod
		.boolean()
		.default(false)
		.describe(
			option({
				alias: 'v',
				description: 'Show what the app writes in its logs meanwhile',
			}),
		),
});

type Properties = {
	readonly options: zod.infer<typeof options>;
};

export default function LoginInstagram({options}: Properties) {
	return (
		<LoginView
			isNew={options.new}
			isBySms={options.sms}
			isVerbose={options.verbose}
		/>
	);
}
