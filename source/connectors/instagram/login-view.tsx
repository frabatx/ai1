import process from 'node:process';
import React, {useEffect, useState} from 'react';
import {Box, Text, useInput} from 'ink';
import {Alert} from '@inkjs/ui';
import LoginForm from '../../ui/components/login-form.js';
import TextInput from '../../ui/components/text-input.js';
import {getErrorText} from '../../utils/error-text.js';
import {getLogger, type LogEntry} from '../../utils/logger.js';
import {InstagramAccount, type LoginResult} from './account.js';
import {getSavedUsername} from './settings.js';

const SHOWN_LOGS = 10;

type Step = {
	readonly name: 'working' | 'password' | 'code' | 'done' | 'failed';
	readonly message?: string;
	/** What to do with the code Instagram asks for */
	readonly sendCode?: (code: string) => Promise<LoginResult>;
};

type LoginViewProperties = {
	/** Asks for the password also when there is a session that works */
	readonly isNew: boolean;
	/** Asks for the code with a text message, instead of the authenticator app */
	readonly isBySms: boolean;
	readonly isVerbose: boolean;
};

export default function LoginView({
	isNew,
	isBySms,
	isVerbose,
}: LoginViewProperties) {
	const [account, setAccount] = useState(
		() => new InstagramAccount(getSavedUsername()),
	);
	const [step, setStep] = useState<Step>({name: 'working'});
	const [code, setCode] = useState('');

	useInput((input, key) => {
		// While the app listens to the keys, the terminal does not do it
		if (key.ctrl && input === 'c') process.kill(process.pid, 'SIGINT');
	});

	useEffect(() => {
		if (step.name === 'failed') process.exitCode = 1;
	}, [step]);

	/** Shows where an answer of Instagram leads */
	const follow = async (work: () => Promise<LoginResult>): Promise<void> => {
		try {
			const result = await work();
			if (result.success) {
				setStep({name: 'done', message: `Logged in as @${result.username}`});
			} else if (result.verificationMessage) {
				setStep({
					name: 'code',
					message: result.verificationMessage,
					sendCode: async code => account.submitLoginCode(code),
				});
			} else if (result.checkpointError) {
				await account.startChallenge();
				setStep({
					name: 'code',
					message: 'Instagram has sent you a code to check that it is you.',
					sendCode: async code => account.sendChallengeCode(code),
				});
			} else {
				setStep({name: 'failed', message: `Not logged in: ${result.error}`});
			}
		} catch (error) {
			setStep({
				name: 'failed',
				message: `Not logged in: ${getErrorText(error)}`,
			});
		}
	};

	useEffect(() => {
		const tryKeptSession = async () => {
			const {success, username} = await account.resume();
			if (success && (await account.imitateOpening())) {
				setStep({
					name: 'done',
					message: `You are already logged in as @${username}`,
				});
				return;
			}

			// The rests of an old session must not go with the new one
			setAccount(new InstagramAccount());
			setStep({name: 'password'});
		};

		if (isNew) setStep({name: 'password'});
		else void tryKeptSession();
		// Only when it opens
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<Box flexDirection="column">
			{step.name === 'working' && (
				<Text>{step.message ?? 'Looking for your session...'}</Text>
			)}
			{step.name === 'password' && (
				<LoginForm
					title="Log in to Instagram"
					onSubmit={(username, password) => {
						// Without the form, a second Enter cannot log in twice
						setStep({name: 'working', message: 'Logging in...'});
						void follow(async () =>
							account.login(username, password, {
								isBySms,
							}),
						);
					}}
				/>
			)}
			{step.name === 'code' && (
				<>
					<Text>{step.message}</Text>
					<Box>
						<Text>Code: </Text>
						<TextInput
							mask="*"
							value={code}
							onChange={setCode}
							onSubmit={() => {
								if (!code.trim()) return;
								setStep({name: 'working', message: 'Checking the code...'});
								void follow(async () => step.sendCode!(code.trim()));
								setCode('');
							}}
						/>
					</Box>
				</>
			)}
			{step.name === 'done' && <Alert variant="success">{step.message}</Alert>}
			{step.name === 'failed' && (
				<>
					<Alert variant="error">{step.message}</Alert>
					<Text dimColor>Logs: {getLogger().getLogFilePath()}</Text>
				</>
			)}
			{isVerbose && <LatestLogs />}
		</Box>
	);
}

/** What the app is writing in its logs */
function LatestLogs() {
	const [entries, setEntries] = useState<LogEntry[]>([]);
	useEffect(
		() =>
			getLogger().onLog(entry => {
				setEntries(previous => [...previous, entry].slice(-SHOWN_LOGS));
			}),
		[],
	);

	return (
		<Box flexDirection="column" marginTop={1}>
			{entries.map(({timestamp, level, message}, index) => (
				<Text key={index} dimColor wrap="truncate">
					{timestamp.slice(11, 19)} {level} {message}
				</Text>
			))}
		</Box>
	);
}
