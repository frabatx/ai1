import React from 'react';
import {appColors} from '../../utils/colors.js';
import FullScreen from './full-screen.js';
import Loader from './loader.js';

/** The whole screen until there is something to show. */
export default function StartScreen({text}: {readonly text: string}) {
	return (
		<FullScreen>
			<Loader title="AI1" text={text} colors={appColors} />
		</FullScreen>
	);
}
