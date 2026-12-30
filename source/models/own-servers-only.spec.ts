import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import {getGlobalDispatcher, MockAgent, setGlobalDispatcher} from 'undici';

const folder = mkdtempSync(join(tmpdir(), 'pdm-own-servers-'));
const startFolder = process.cwd();
const startDispatcher = getGlobalDispatcher();
const agent = new MockAgent();
let asked = 0;
let getModelPricing: typeof import('@/models/index').getModelPricing;

test.before(async () => {
	// Read when the cache module loads, so set before the import.
	process.env.XDG_CACHE_HOME = join(folder, 'cache');
	process.chdir(folder);
	agent.disableNetConnect();
	setGlobalDispatcher(agent);
	agent
		.get('https://models.dev')
		.intercept({path: '/api.json'})
		.reply(200, () => {
			asked++;
			return {
				maker: {
					name: 'Maker',
					models: {
						'some-model': {
							id: 'some-model',
							name: 'Some Model',
							cost: {input: 2, output: 4},
						},
					},
				},
			};
		})
		.persist();
	({getModelPricing} = await import('@/models/index'));
});

test.after.always(() => {
	process.chdir(startFolder);
	setGlobalDispatcher(startDispatcher);
	rmSync(folder, {recursive: true, force: true});
});

function useProviders(...baseUrls: string[]): void {
	const providers = baseUrls.map((baseUrl, index) => ({
		name: `server-${index}`,
		baseUrl,
		models: ['some-model'],
	}));
	writeFileSync(
		join(folder, 'agents.config.json'),
		JSON.stringify({pdm: {providers}}),
	);
}

test.serial('models.dev is not asked when every provider is the user\'s own', async t => {
	useProviders('http://127.0.0.1:8090/v1', 'http://10.0.0.5/v1');
	t.is(await getModelPricing('model-one'), null);
	t.is(asked, 0);
});

test.serial('it is asked once a hosted provider is added', async t => {
	useProviders('http://127.0.0.1:8090/v1', 'https://api.example.com/v1');
	t.is((await getModelPricing('some-model'))?.input, 2);
	t.is(asked, 1);
});
