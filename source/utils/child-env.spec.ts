import test from 'ava';
import {substituteEnvVars} from '@/config/env-substitution';
import {mergeEnv} from '@/custom-tools/handler';
import {BashExecutor} from '@/services/bash-executor';
import {childEnv} from './child-env';

test.serial('commands get neither PDM settings nor provider keys', async t => {
	Object.assign(process.env, {
		PDM_TEST_SETTING: 'made-up-1',
		MADE_UP_PROVIDER_KEY: 'made-up-2',
		MADE_UP_OTHER_TOKEN: 'made-up-3',
		MADE_UP_FOLDER: 'made-up-4',
	});
	try {
		const settings = substituteEnvVars({
			providers: [
				// biome-ignore lint/suspicious/noTemplateCurlyInString: the setting's own syntax
				{apiKey: '${MADE_UP_PROVIDER_KEY}', name: '$MADE_UP_FOLDER'},
			],
		});
		t.is(settings.providers[0].apiKey, 'made-up-2');

		for (const env of [childEnv(), mergeEnv(undefined)]) {
			t.is(env.PDM_TEST_SETTING, undefined);
			t.is(env.MADE_UP_PROVIDER_KEY, undefined);
			t.is(env.MADE_UP_OTHER_TOKEN, 'made-up-3');
			t.is(env.MADE_UP_FOLDER, 'made-up-4');
			t.is(env.PATH, process.env.PATH);
		}

		if (process.platform !== 'win32') {
			const {promise} = new BashExecutor().execute(
				'echo "[$PDM_TEST_SETTING$MADE_UP_PROVIDER_KEY$MADE_UP_OTHER_TOKEN]"',
			);
			t.regex((await promise).fullOutput, /\[made-up-3\]/);
		}
	} finally {
		for (const name of [
			'PDM_TEST_SETTING',
			'MADE_UP_PROVIDER_KEY',
			'MADE_UP_OTHER_TOKEN',
			'MADE_UP_FOLDER',
		]) {
			delete process.env[name];
		}
	}
});
