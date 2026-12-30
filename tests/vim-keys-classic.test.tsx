import test from 'ava';
import {testKeys} from './_vim-keys.js';

// On its own: the layout is one for the whole file
testKeys(test, false);
