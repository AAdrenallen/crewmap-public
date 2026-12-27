// Runs a voice pack through the slim engine and compares it with reference outputs from the full ONNX Runtime.
// Built and run by tools/voice/ort/test-engine.sh (ARM64 under qemu; correctness only, qemu speed means nothing).
// Case file, little endian: u32 inputs, then per tensor: u32 name length, name, u32 type (1 float, 7 int64), u32 rank,
// i64 dims..., data; then one reference output tensor in the same form.
#include <cstdarg>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <string>
#include <vector>
#include "onnxruntime_cxx_api.h"

#ifdef __ANDROID__  // the same test also builds against an official Linux engine (test-official.sh)
// liblog has no static version and the static libdl clashes with LTO: print, and load nothing.
extern "C" void* dlopen(const char*, int) { return nullptr; }
extern "C" void* dlsym(void*, const char*) { return nullptr; }
extern "C" int dlclose(void*) { return 0; }
extern "C" char* dlerror() { return const_cast<char*>("static"); }
extern "C" int dladdr(const void*, void*) { return 0; }
extern "C" int __android_log_print(int, const char*, const char* f, ...) { return std::fputs(f, stderr); }
extern "C" int __android_log_write(int, const char*, const char* m) { return std::fputs(m, stderr); }
extern "C" int __android_log_vprint(int, const char*, const char* f, va_list a) { return std::vfprintf(stderr, f, a); }
#endif

struct T { std::string name; uint32_t type; std::vector<int64_t> dims; std::vector<char> data; };
template <class V> V rd(std::ifstream& f) { V v; f.read(reinterpret_cast<char*>(&v), sizeof v); return v; }
static T tensor(std::ifstream& f) {
  T t; t.name.resize(rd<uint32_t>(f)); f.read(t.name.data(), t.name.size());
  t.type = rd<uint32_t>(f); size_t n = 1; t.dims.resize(rd<uint32_t>(f));
  for (auto& d : t.dims) { d = rd<int64_t>(f); n *= d; }
  t.data.resize(n * (t.type == 7 ? 8 : 4)); f.read(t.data.data(), t.data.size()); return t;
}

int main(int argc, char** argv) {
  int bad = 0;
  Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "t");
  auto mem = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
  for (int a = 1; a + 1 < argc; a += 2) {
    try {
      Ort::SessionOptions so;  // the app's options (apps/mobile/src/core/supertonic.ts)
      so.SetIntraOpNumThreads(4); so.SetInterOpNumThreads(1); so.SetGraphOptimizationLevel(ORT_ENABLE_ALL);
      Ort::Session s(env, argv[a], so);
      std::ifstream f(argv[a + 1], std::ios::binary);
      std::vector<T> in(rd<uint32_t>(f)); for (auto& t : in) t = tensor(f);
      T ref = tensor(f);
      std::vector<Ort::Value> v; std::vector<const char*> names;
      for (auto& t : in) {
        names.push_back(t.name.c_str());
        v.push_back(Ort::Value::CreateTensor(mem, t.data.data(), t.data.size(), t.dims.data(), t.dims.size(), static_cast<ONNXTensorElementDataType>(t.type)));
      }
      const char* on = ref.name.c_str();
      auto o = s.Run(Ort::RunOptions{}, names.data(), v.data(), v.size(), &on, 1);
      const float *x = o[0].GetTensorData<float>(), *y = reinterpret_cast<const float*>(ref.data.data());
      size_t n = o[0].GetTensorTypeAndShapeInfo().GetElementCount(), m = ref.data.size() / 4; double e = 0, p = 0;
      for (size_t i = 0; i < n && i < m; i++) { e += (x[i] - y[i]) * (x[i] - y[i]); p += y[i] * y[i]; }
      double rel = std::sqrt(e / (p + 1e-12)); bool ok = n == m && rel < 0.05; bad += !ok;
      uint64_t h = 1469598103934665603ull; auto raw = reinterpret_cast<const unsigned char*>(x); for (size_t i = 0; i < n * 4; i++) h = (h ^ raw[i]) * 1099511628211ull;
      printf("%s %s relative error %.5f output %016llx\n", ok ? "ok  " : "FAIL", argv[a], rel, static_cast<unsigned long long>(h));  // same number from two engines = same bits
    } catch (const std::exception& e) { bad++; printf("FAIL %s %s\n", argv[a], e.what()); }
    fflush(stdout);
  }
  return bad;
}
