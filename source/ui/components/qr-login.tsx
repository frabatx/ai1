import process from 'node:process';
import React, {useEffect, useState} from 'react';
import {Box, Text, useInput} from 'ink';
import {Alert} from '@inkjs/ui';
import {getErrorText} from '../../utils/error-text.js';
import {getLogger} from '../../utils/logger.js';
import QrCode from './qr-code.js';
import TextInput from './text-input.js';

export type LoginQuestion = {
	/** Before what is written, such as `Password` */
	readonly label: string;
	/** What to know to answer, a line each */
	readonly help?: readonly string[];
	/** Why it is asked again */
	readonly problem?: string;
	/** Whether to hide what is written */
	readonly isSecret?: boolean;
};

/** What a service can show and ask while someone logs in */
export type LoginScreen = {
	/** Also when the one on screen is no longer good */
	readonly showCode: (text: string) => void;
	readonly showProgress: (text: string) => void;
	/** The answer is as it was written, and never empty */
	readonly ask: (question: LoginQuestion) => Promise<string>;
	/** Set off when the screen closes, however it went */
	readonly signal: AbortSignal;
};

type Step =
	| {readonly name: 'progress' | 'done' | 'failed'; readonly text: string}
	| {readonly name: 'code'; readonly text: string}
	| {
			readonly name: 'question';
			readonly question: LoginQuestion;
			readonly answer: (text: string) => void;
	  };

type QrLoginProperties = {
	/** Such as `Log in to Telegram` */
	readonly title: string;
	/** Where the phone has what frames the code, a line each */
	readonly steps: readonly string[];
	/**
	 * Talks to the service until someone is logged in, or throws why nobody is.
	 *
	 * @returns what to say at the end
	 */
	readonly logIn: (screen: LoginScreen) => Promise<string>;
};

/** Logs in by framing a code with the phone, whichever the service is. */
export default function QrLogin({title, steps, logIn}: QrLoginProperties) {
	const [step, setStep] = useState<Step>({
		name: 'progress',
		text: 'One moment...',
	});
	const isOver = step.name === 'done' || step.name === 'failed';

	useInput(
		(input, key) => {
			// While the app listens to the keys, the terminal does not do it
			if (key.ctrl && input === 'c') process.kill(process.pid, 'SIGINT');
		},
		// Listening keeps the app open
		{isActive: !isOver},
	);

	useEffect(() => {
		const controller = new AbortController();
		const {signal} = controller;
		// What arrives after the end must not take the place of how it went
		const show = (next: Step) => {
			if (!signal.aborted) setStep(next);
		};

		const run = async () => {
			try {
				const text = await logIn({
					showCode(text) {
						show({name: 'code', text});
					},
					showProgress(text) {
						show({name: 'progress', text});
					},
					ask: async question =>
						new Promise(answer => {
							show({name: 'question', question, answer});
						}),
					signal,
				});
				show({name: 'done', text});
			} catch (error) {
				if (!signal.aborted) process.exitCode = 1;
				show({name: 'failed', text: `Not logged in: ${getErrorText(error)}`});
			}

			controller.abort();
		};

		void run();
		return () => {
			controller.abort();
		};
		// Only when it opens
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<Box flexDirection="column">
			{!isOver && <Text bold>{title}</Text>}
			{step.name === 'progress' && <Text>{step.text}</Text>}
			{step.name === 'code' && (
				<>
					{steps.map((line, index) => (
						<Text key={line}>
							{index + 1}. {line}
						</Text>
					))}
					<QrCode text={step.text} />
					<Text dimColor>
						It changes by itself when it expires. If you do not see all of it,
						make this window bigger.
					</Text>
				</>
			)}
			{step.name === 'question' && (
				<Question
					question={step.question}
					onAnswer={text => {
						// Without the question, a second Enter cannot answer twice
						setStep({name: 'progress', text: 'One moment...'});
						step.answer(text);
					}}
				/>
			)}
			{step.name === 'done' && <Alert variant="success">{step.text}</Alert>}
			{step.name === 'failed' && (
				<>
					<Alert variant="error">{step.text}</Alert>
					<Text dimColor>Logs: {getLogger().getLogFilePath()}</Text>
				</>
			)}
		</Box>
	);
}

function Question({
	question: {label, help = [], problem, isSecret},
	onAnswer,
}: {
	readonly question: LoginQuestion;
	readonly onAnswer: (text: string) => void;
}) {
	const [text, setText] = useState('');
	return (
		<>
			{help.map(line => (
				<Text key={line}>{line}</Text>
			))}
			{problem && <Text color="red">{problem}</Text>}
			<Box>
				<Text>{label}: </Text>
				<TextInput
					mask={isSecret ? '*' : undefined}
					value={text}
					onChange={setText}
					onSubmit={() => {
						if (text.trim()) onAnswer(text);
					}}
				/>
			</Box>
		</>
	);
}
