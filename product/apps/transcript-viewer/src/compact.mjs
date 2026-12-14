import {resolve} from 'node:path';
import {compactLegacyArchives} from '../../../packages/transcript-storage/src/index.mjs';
if(process.argv.length!==4)throw Error('Usage: node src/compact.mjs ARCHIVE_DIRECTORY BACKUP_DIRECTORY');
const result=await compactLegacyArchives(resolve(process.argv[2]),resolve(process.argv[3]));
console.log(JSON.stringify(result,null,2));
if(result.retained||result.invalid)process.exitCode=1;
