import test from 'ava';
import {deletesWholeTree} from './destructive-command';

for (const command of [
	'rm -rf /',
	'rm -fr /',
	'rm -r -f /',
	'rm -rf /*',
	'rm --recursive --force /',
	'rm -rf ~',
	'rm -rf ~/',
	'rm -rf "$HOME"',
	// biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax
	'rm -Rf ${HOME}/*',
	'cd /tmp && sudo rm -rf -- /',
	'bash -c "rm -rf ~"',
	'/bin/rm -rf build /',
]) {
	test(`refuses: ${command}`, t => t.true(deletesWholeTree(command)));
}

for (const command of [
	'rm -rf /tmp/build',
	'rm -rf ./dist',
	'rm -rf ~/project/dist',
	'rm -rf $HOME/project/dist',
	'rm notes.txt',
	'ls / && rm -r dist',
	'npm run rm-cache /',
]) {
	test(`allows: ${command}`, t => t.false(deletesWholeTree(command)));
}
