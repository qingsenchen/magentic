"""llama.cpp Python bindings: local GGUF, Chat Completions including tools.

Tool support depends on the GGUF's instruction training and chat format; the
runtime validates its structured response instead of extracting calls from text.
"""

def run(profile, request):
    from llama_cpp import Llama
    options = profile['options']
    model = Llama(model_path=profile['model_path'], n_ctx=options.get('context_size', 8192),
                  n_gpu_layers=options.get('gpu_layers', 0), verbose=False,
                  **({'chat_format': options['chat_format']} if options.get('chat_format') else {}))
    try:
        args = dict(messages=request['messages'], max_tokens=min(request.get('max_tokens', 1024), options.get('max_tokens', 4096)),
                    temperature=options.get('temperature', .7))
        if request.get('tools'):
            args.update(tools=request['tools'], tool_choice='auto')
        return model.create_chat_completion(**args)
    finally:
        model.close()
