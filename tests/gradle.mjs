// Use a reviewed POSIX wrapper, pinned distribution and SDK supplied by the operator.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {baseline,rightsFor,saveTrust} from '../scripts/workbench/policy.mjs';
import {workspace} from '../scripts/workbench/index.mjs';

const [base,distribution,checksum,jdk,sdk,host='omp']=process.argv.slice(2);
if (!sdk) throw Error('Usage: node tests/gradle.mjs WRAPPER_ROOT GRADLE_ZIP WRAPPER_SHA256 JDK17 SDK35 [omp|pi]');
const trial=fs.mkdtempSync(path.join(os.tmpdir(),'aw-gradle-'));
const root=path.join(trial,'app');
process.env.XDG_STATE_HOME=path.join(trial,'state');
const write=(file,body)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),body);};
try {
  for (const file of ['gradlew','gradle/wrapper/gradle-wrapper.properties','gradle/wrapper/gradle-wrapper.jar'])
    write(file,fs.readFileSync(path.join(base,file)));
  write('gradle.properties','android.useAndroidX=true\nlocalSetting=DO_NOT_SHARE\n');
  write('settings.gradle',"rootProject.name='AndroidTrial'");
  write('gradle/dependencies.gradle','ext.depVersion="1"');
  write('gradle/extra.groovy','ext.extraVersion="1"');
  write('src/Main.java','public class Main extends android.app.Activity {}');
  write('src/AndroidManifest.xml','<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="org.example.main"><application/></manifest>');
  write('build.gradle',`apply from: 'gradle/dependencies.gradle'
    apply from: 'gradle/extra.groovy'
    tasks.register('assembleDebug') {
    doLast {
      assert gradle.startParameter.offline
      assert project.findProperty('android.useAndroidX')=='true'
      assert !project.hasProperty('localSetting')
      assert !file('/home').exists()
      assert !file('/repositories').exists()
      assert !java.net.NetworkInterface.networkInterfaces().anyMatch { !it.loopback }
      assert !file('/prepared').canWrite()
      def sdk=System.getenv('ANDROID_HOME')
      def tools=sdk+'/build-tools/35.0.0/'
      def jar=sdk+'/platforms/android-35/android.jar'
      mkdir 'build/classes'
      exec {commandLine System.getenv('JAVA_HOME')+'/bin/javac','-classpath',jar,'-d','build/classes','src/Main.java'}
      exec {commandLine tools+'d8','--lib',jar,'--min-api','26','--output','build','build/classes/Main.class'}
      exec {commandLine tools+'aapt2','link','-I',jar,'--manifest','src/AndroidManifest.xml','-o','build/resources.apk'}
      assert file('build/classes.dex').length()>100
      assert file('build/resources.apk').length()>100
      println 'android-bytecode-and-resources-ok'
    }
  }`);
  saveTrust(root,host,baseline(root,host),'development',{});
  const main=workspace({root,host,role:'main',session:'android',reject:()=>{}});
  const scope=await main.execute({op:'scope'});
  const program=fileURLToPath(new URL('../scripts/workbench/prepare.mjs',import.meta.url));
  assert.equal(scope.preparation.program,program);
  const inputs=process.env.AW_TEST_ARCHIVES ? JSON.parse(process.env.AW_TEST_ARCHIVES) : ['--jdk',jdk,'--sdk',sdk];
  execFileSync(process.execPath,[program,host,'gradle','--distribution',distribution,'--wrapper-sha256',checksum,...inputs,
    '--platform','35','--build-tools','35.0.0'],{cwd:root,stdio:'inherit',timeout:60000});
  const lane={files:scope.files,create:[],write:['src/Main.java'],generation:rightsFor(root,host,'builder').generation,
    commands:['gradle-assembleDebug'],cwd:root,dir:root,read:file=>fs.readFileSync(path.join(root,file),'utf8')};
  const worker=workspace({root,host,role:'builder',lane,session:'android',reject:()=>{}});
  const request={op:'run',id:'gradle-assembleDebug'};
  const result=await worker.execute(request);
  assert(result.passed,result.output);assert.match(result.output,/android-bytecode-and-resources-ok/);
  assert(!fs.existsSync(path.join(root,'build')) && !fs.existsSync(path.join(root,'.gradle')));
  write('gradle/dependencies.gradle','ext.depVersion="2"');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'stale');
  await assert.rejects(worker.execute(request),/resources changed/);
  write('gradle/dependencies.gradle','ext.depVersion="1"');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'prepared');
  write('gradle/extra.groovy','ext.extraVersion="2"');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'stale');
  await assert.rejects(worker.execute(request),/resources changed/);
  write('gradle/extra.groovy','ext.extraVersion="1"');
  fs.appendFileSync(path.join(root,'gradle/wrapper/gradle-wrapper.jar'),'changed');
  await assert.rejects(main.execute(request),/resources changed/);
  console.log(host+': project wrapper, JDK, Android API 35, D8 bytecode, AAPT2 resources, isolated outputs and stale wrapper rejection passed.');
} finally {fs.rmSync(trial,{recursive:true,force:true});}
