#!/usr/bin/zsh -f
# Link the product's static archives from the private build-unsigned.mjs project.
set -eu
root=${1:?pass the private App build directory}
[[ $root == ${XDG_CACHE_HOME:?}/* && ${root:A} == $root && -d $root/project/entry ]]
entry=$root/project/entry
src=$entry/src/main/cpp
lib=$entry/.cxx/default/default/debug/arm64-v8a
[[ -f $lib/libdsh_broker.a && ! -e $root/app-probe && ! -L $root/app-probe ]]
priv=$(mktemp -d "${TMPDIR:?}/dsh-probe.XXXXXXXX")
trap '[[ ${priv:A} == $priv && ${priv:h} == ${TMPDIR%/} && ${priv:t} == dsh-probe.* ]] && rm -rf -- "${priv:?}"' EXIT
clang++ -std=c++17 -pthread -static-libstdc++ -DDSH_NATIVE_DIAGNOSTICS_FILE=1 -I"$src" \
  "${0:A:h}/test-app-probe.cpp" "$lib/libdsh_broker.a" "$lib/broker_sdk/libob_remote.a" \
  "$src"/tpr/broker-native-arm64/lib/lib{xquic-static,juice,cjson,curl,ssl,crypto}.a \
  "$lib/libdsh_connection_diagnostics.a" "$lib/libdsh_launcher_core.a" -lhilog_ndk.z -lm -ldl \
  -o "$priv/probe"
# Some SDKs reserve a placeholder section; the linked executable still requires signing.
llvm-objcopy --remove-section=.codesign "$priv/probe" "$priv/unsigned"
binary-sign-tool sign -inFile "$priv/unsigned" -outFile "$root/app-probe" -selfSign 1
chmod 755 "$root/app-probe"
"$root/app-probe" </dev/null || [[ $? == 2 ]]
